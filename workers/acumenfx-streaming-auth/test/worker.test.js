import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

function fakeDatabase({ user = null, sessions = [] } = {}) {
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (sql.includes("FROM sessions")) return user;
          if (sql.includes("FROM users") && sql.includes("WHERE id = ?")) {
            return user;
          }
          return null;
        },
        async all() {
          return { results: sessions };
        },
        async run() {
          return { success: true };
        }
      };
      return statement;
    },
    async batch() {
      return [];
    }
  };

  return db;
}

test("health endpoint checks and cleans the database", async () => {
  const response = await worker.fetch(
    new Request("https://worker.test/api/health"),
    { DB: fakeDatabase() }
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
});

test("profile-picture endpoint rejects invalid data", async () => {
  const response = await worker.fetch(
    new Request("https://worker.test/api/me/profile-picture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile_picture: "javascript:alert(1)" })
    }),
    { DB: fakeDatabase() }
  );
  assert.equal(response.status, 400);
});

test("profile-picture endpoint accepts removal for an authenticated user", async () => {
  const user = {
    id: "user-1",
    username: "tester",
    email: "tester@example.com",
    password_hash: "unused",
    display_name: null,
    profile_picture: null,
    email_verified: 1,
    created_at: 1,
    updated_at: 1
  };
  const response = await worker.fetch(
    new Request("https://worker.test/api/me/profile-picture", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer valid-token"
      },
      body: JSON.stringify({ profile_picture: null })
    }),
    { DB: fakeDatabase({ user }) }
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.profile_picture, null);
});

test("account deletion requires a password", async () => {
  const response = await worker.fetch(
    new Request("https://worker.test/api/me", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    }),
    { DB: fakeDatabase() }
  );
  assert.equal(response.status, 400);
});

test("session endpoint rejects an unauthenticated request", async () => {
  const response = await worker.fetch(
    new Request("https://worker.test/api/sessions"),
    { DB: fakeDatabase() }
  );
  assert.equal(response.status, 401);
});

test("football poster endpoint rejects unsupported hosts", async () => {
  const response = await worker.fetch(
    new Request(
      "https://worker.test/api/football-poster?url=https%3A%2F%2Fexample.com%2Fposter.jpg"
    ),
    { DB: fakeDatabase() }
  );
  assert.equal(response.status, 400);
});
