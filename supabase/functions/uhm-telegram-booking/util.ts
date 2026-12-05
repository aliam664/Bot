// Small string helpers.
export const clean = (s, n = 500) => String(s || "").trim().slice(0, n);
