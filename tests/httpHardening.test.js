process.env.CORS_ORIGINS = "https://shop.example, https://admin.example/";

const request = require("supertest");
const app = require("../app");

describe("CORS allowlist", () => {
  it("allows a listed origin with credentials", async () => {
    const res = await request(app).get("/api/product/categories").set("Origin", "https://admin.example");
    expect(res.headers["access-control-allow-origin"]).toBe("https://admin.example");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("does not grant an unlisted origin", async () => {
    const res = await request(app).get("/api/product/categories").set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("leaves requests without an Origin (mobile apps) alone", async () => {
    const res = await request(app).get("/api/product/categories");
    expect(res.status).toBe(200);
  });
});

describe("security headers", () => {
  it("sets baseline headers and hides Express", async () => {
    const res = await request(app).get("/api/product/categories");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});
