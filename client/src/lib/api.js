import axios from "axios";

// Single API client: relative /api works in dev (Vite proxy) and on Vercel.
const api = axios.create({ baseURL: "/api" });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("cs_token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  } else if (typeof window !== "undefined") {
    const queryTenant = new URLSearchParams(window.location.search).get("tenant")?.trim();
    if (queryTenant) sessionStorage.setItem("cs_tenant", queryTenant);
    const tenant = queryTenant || sessionStorage.getItem("cs_tenant");
    if (tenant) config.headers["x-tenant"] = tenant;
  }
  // The outlet the user is currently working in. Sent on every request so a
  // chain manager can switch branches without logging in again; the server
  // still checks they are allowed into it.
  const outlet = localStorage.getItem("cs_outlet");
  if (outlet) config.headers["x-outlet"] = outlet;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401 && window.location.pathname.startsWith("/admin")) {
      localStorage.removeItem("cs_token");
      localStorage.removeItem("cs_user");
      localStorage.removeItem("cs_outlet");
      if (!window.location.pathname.startsWith("/admin/login")) {
        window.location.href = "/admin/login";
      }
    }
    return Promise.reject(err);
  }
);

export const errMsg = (err) => err?.response?.data?.message || err?.message || "Something went wrong";

/**
 * Download a file through the authenticated client.
 * window.open() cannot attach the Authorization header, which is why the CSV
 * export buttons opened a fresh tab showing {"message":"Not authenticated"}.
 */
export const downloadFile = async (path, filename) => {
  const response = await api.get(path, { responseType: "blob" });
  const url = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

export default api;
