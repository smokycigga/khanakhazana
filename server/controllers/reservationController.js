import { z } from "zod";

import Reservation from "../models/Reservation.js";
import Table from "../models/Table.js";
import { RESERVATION_STATUSES } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { currentOutletId } from "../models/base.js";
import { istDateString } from "../utils/dates.js";

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

const isValidCalendarDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const isValidTime24 = (value) => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const reservationSchema = z.object({
  name: z.string().min(1).max(80),
  phone: z.string().min(6).max(20),
  date: z.string().refine(isValidCalendarDate, "Invalid calendar date (expected YYYY-MM-DD)"),
  time: z.string().refine(isValidTime24, "Invalid time (expected HH:MM)"),
  guests: z.number().int().min(1).max(200),
  tableIds: z.array(objectIdSchema).max(12).optional(),
  occasion: z.string().max(80).optional(),
  notes: z.string().max(500).optional(),
});

export const listReservations = [protect, requirePerm("orders:read"), async (req, res) => {
  if (req.query.date && !isValidCalendarDate(req.query.date)) {
    return res.status(400).json({ message: "Invalid date (expected YYYY-MM-DD)" });
  }
  const date = req.query.date || istDateString();
  const filter = req.query.all === "1" ? {} : { date };
  if (req.query.status) filter.status = req.query.status;

  const reservations = await Reservation.find(filter)
    .sort({ date: 1, time: 1 })
    .populate("tables", "name area")
    .lean();

  res.json({ reservations, date });
}];

export const createReservation = [protect, requirePerm("orders:write"), validate(reservationSchema), async (req, res) => {
  const { tableIds = [], ...body } = req.body;

  if (tableIds.length) {
    const tables = await Table.find({ _id: { $in: tableIds } }).select("_id").lean();
    if (tables.length !== tableIds.length) {
      return res.status(400).json({ message: "One or more tables no longer exist" });
    }
  }

  // Two bookings on the same table at the same time is the one thing a
  // reservation book exists to prevent.
  if (tableIds.length) {
    const clash = await Reservation.findOne({
      date: body.date,
      time: body.time,
      status: { $in: ["booked", "seated"] },
      tables: { $in: tableIds },
    }).lean();
    if (clash) {
      return res.status(409).json({
        message: `That table is already booked at ${body.time} for ${clash.name}`,
      });
    }
  }

  const reservation = await Reservation.create({
    ...body,
    tables: tableIds,
    outlet: currentOutletId() || null,
  });

  await writeAudit({
    req, action: "reservation.create", entity: "Reservation", entityId: reservation._id,
    meta: `${reservation.name} · ${reservation.date} ${reservation.time} · ${reservation.guests}p`,
  });

  res.status(201).json({ reservation });
}];

export const updateReservation = [protect, requirePerm("orders:write"), validate(reservationSchema.partial()), async (req, res) => {
  const reservation = await Reservation.findById(req.params.id);
  if (!reservation) return res.status(404).json({ message: "Reservation not found" });

  const before = reservation.toObject();
  const { tableIds, ...body } = req.body;

  if (tableIds?.length) {
    const tables = await Table.find({ _id: { $in: tableIds } }).select("_id").lean();
    if (tables.length !== tableIds.length) {
      return res.status(400).json({ message: "One or more tables no longer exist" });
    }
  }

  const nextDate = body.date ?? reservation.date;
  const nextTime = body.time ?? reservation.time;
  const nextTables = tableIds !== undefined ? tableIds : (reservation.tables || []).map(String);

  if (nextTables.length && ["booked", "seated"].includes(reservation.status)) {
    const clash = await Reservation.findOne({
      _id: { $ne: reservation._id },
      date: nextDate,
      time: nextTime,
      status: { $in: ["booked", "seated"] },
      tables: { $in: nextTables },
    }).lean();
    if (clash) {
      return res.status(409).json({
        message: `That table is already booked at ${nextTime} for ${clash.name}`,
      });
    }
  }

  Object.assign(reservation, body);
  if (tableIds !== undefined) reservation.tables = tableIds;
  await reservation.save();

  await writeAudit({
    req, action: "reservation.update", entity: "Reservation", entityId: reservation._id,
    before, after: reservation.toObject(),
    fields: ["name", "phone", "date", "time", "guests", "occasion", "notes", "tables"],
  });

  res.json({ reservation });
}];

const statusSchema = z.object({ status: z.enum(RESERVATION_STATUSES) });

export const updateReservationStatus = [protect, requirePerm("orders:write"), validate(statusSchema), async (req, res) => {
  const reservation = await Reservation.findById(req.params.id);
  if (!reservation) return res.status(404).json({ message: "Reservation not found" });

  reservation.status = req.body.status;
  await reservation.save();

  // Seating a guest occupies the table, so the floor screen stays truthful.
  if (req.body.status === "seated" && reservation.tables?.length) {
    await Table.updateMany(
      { _id: { $in: reservation.tables } },
      { $set: { status: "occupied" } }
    );
  }
  if (["completed", "cancelled", "no_show"].includes(req.body.status) && reservation.tables?.length) {
    // Only free tables that have no open bill and are not still held by another seated booking.
    const stillSeated = await Reservation.find({
      _id: { $ne: reservation._id },
      status: "seated",
      tables: { $in: reservation.tables },
    })
      .select("tables")
      .lean();
    const busyIds = new Set(stillSeated.flatMap((row) => (row.tables || []).map(String)));
    const toFree = reservation.tables.filter((id) => !busyIds.has(String(id)));
    if (toFree.length) {
      await Table.updateMany(
        { _id: { $in: toFree }, currentOrder: null },
        { $set: { status: "free" } }
      );
    }
  }

  await writeAudit({
    req, action: "reservation.status", entity: "Reservation", entityId: reservation._id,
    meta: req.body.status,
  });

  res.json({ reservation });
}];

export const removeReservation = [protect, requirePerm("orders:write"), async (req, res) => {
  const reservation = await Reservation.findById(req.params.id);
  if (!reservation) return res.status(404).json({ message: "Reservation not found" });

  await reservation.deleteOne();
  await writeAudit({ req, action: "reservation.delete", entity: "Reservation", entityId: reservation._id });
  res.json({ message: "Reservation deleted" });
}];
