import request from "supertest";
import { createApp } from "../src/app.js";
import { createDb, type Db } from "../src/db.js";

// Each test file gets a fresh in-memory database with migrations + seed users applied.
export async function setup() {
  const db: Db = await createDb();
  const app = createApp(db);
  const as = (userId: string) => ({
    get: (url: string) => request(app).get(url).set("x-user-id", userId),
    post: (url: string, body?: object) => request(app).post(url).set("x-user-id", userId).send(body),
    patch: (url: string, body?: object) => request(app).patch(url).set("x-user-id", userId).send(body),
  });
  return { db, app, as, anon: request(app) };
}
