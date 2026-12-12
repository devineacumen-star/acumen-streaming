
const SITE_ORIGIN = "https://acumen-74p.pages.dev";
const PASSWORD_ITERATIONS = 100000;
const SESSION_DAYS = 30;
const CODE_MINUTES = 10;

function corsHeaders() {
  return {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": SITE_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin"
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders()
  });
}

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64url(value) {
  const normal = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normal + "=".repeat((4 - normal.length % 4) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );

  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

function makeCode() {
  const limit = Math.floor(4294967296 / 1000000) * 1000000;
  let number;

  do {
    number = crypto.getRandomValues(new Uint32Array(1))[0];
  } while (number >= limit);

  return String(number % 1000000).padStart(6, "0");
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: PASSWORD_ITERATIONS,
      hash: "SHA-256"
    },
    key,
    256
  );

  return `pbkdf2$${PASSWORD_ITERATIONS}$${base64url(salt)}$${base64url(new Uint8Array(bits))}`;
}

async function checkPassword(password, storedHash) {
  try {
    const parts = storedHash.split("$");

    if (parts.length !== 4 || parts[0] !== "pbkdf2") {
      return false;
    }

    const iterations = Number(parts[1]);

    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000000) {
      return false;
    }

    const salt = fromBase64url(parts[2]);
    const expected = fromBase64url(parts[3]);

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );

    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt,
        iterations,
        hash: "SHA-256"
      },
      key,
      256
    );

    const actual = new Uint8Array(bits);

    if (actual.length !== expected.length) {
      return false;
    }

    let difference = 0;

    for (let i = 0; i < actual.length; i++) {
      difference |= actual[i] ^ expected[i];
    }

    return difference === 0;
  } catch {
    return false;
  }
}

async function readBody(request) {
  try {
    const body = await request.json();

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return null;
    }

    return body;
  } catch {
    return null;
  }
}

async function bumpRateLimit(env, rateKey, limit) {
  const now = Math.floor(Date.now() / 1000);
  const resetBefore = now - 900;

  await env.DB.prepare(`
    INSERT INTO auth_rate_limits
      (rate_key, attempts, window_started_at, expires_at)
    VALUES (?, 1, ?, ?)
    ON CONFLICT(rate_key) DO UPDATE SET
      attempts = CASE
        WHEN auth_rate_limits.window_started_at <= ? THEN 1
        ELSE auth_rate_limits.attempts + 1
      END,
      window_started_at = CASE
        WHEN auth_rate_limits.window_started_at <= ? THEN ?
        ELSE auth_rate_limits.window_started_at
      END,
      expires_at = ?
  `).bind(
    rateKey,
    now,
    now + 900,
    resetBefore,
    resetBefore,
    now,
    now + 900
  ).run();

  const result = await env.DB.prepare(
    "SELECT attempts FROM auth_rate_limits WHERE rate_key = ?"
  ).bind(rateKey).first();

  return result && result.attempts <= limit;
}

async function checkRateLimit(request, env, action, limit = 5) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  return bumpRateLimit(env, action + ":" + await sha256(ip), limit);
}

async function sendEmail(env, to, subject, message) {
  if (!env.RESEND_API_KEY) {
    console.error("email: RESEND_API_KEY is not configured on this Worker");
    return { ok: false, status: 0, messageId: null, error: "missing_api_key" };
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: "AcumenFx <onboarding@resend.dev>",
      to: [to],
      subject,
      text: message
    })
  });

  let payload = null;

  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    console.error("email: Resend rejected the message", {
      subject,
      status: response.status,
      resendName: payload && payload.name,
      resendMessage: payload && payload.message
    });

    return {
      ok: false,
      status: response.status,
      messageId: null,
      error: (payload && (payload.name || payload.message)) || "rejected"
    };
  }

  console.log("email: Resend accepted the message", {
    subject,
    status: response.status,
    messageId: payload && payload.id
  });

  return {
    ok: true,
    status: response.status,
    messageId: (payload && payload.id) || null,
    error: null
  };
}

async function createCode(env, userId, purpose) {
  const code = makeCode();
  const id = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + CODE_MINUTES * 60;
  const codeHash = await sha256(userId + ":" + code);

  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM verification_codes WHERE user_id = ? AND purpose = ?"
    ).bind(userId, purpose),

    env.DB.prepare(`
      INSERT INTO verification_codes
        (id, user_id, code_hash, purpose, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(id, userId, codeHash, purpose, expiresAt, now)
  ]);

  return { id, code, expiresAt };
}

async function register(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const username = String(body.username || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const nationality = String(body.nationality || "").trim().slice(0, 80);
  const gender = String(body.gender || "").trim().slice(0, 40);
  const dateOfBirth = String(body.date_of_birth || "").trim();
  if (dateOfBirth && (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || Number.isNaN(Date.parse(dateOfBirth)) || dateOfBirth > new Date().toISOString().slice(0, 10))) return json({ success: false, message: "Enter a valid date of birth." }, 400);

  if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(username)) {
    return json({
      success: false,
      message: "Username must be 3–20 characters using letters, numbers, dots, underscores or hyphens."
    }, 400);
  }

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return json({
      success: false,
      message: "Enter a valid email address."
    }, 400);
  }

  if (password.length < 8 || password.length > 128) {
    return json({
      success: false,
      message: "Password must be between 8 and 128 characters."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "register")) {
      return json({
        success: false,
        message: "Too many registration attempts. Please try again later."
      }, 429);
    }

    const existing = await env.DB.prepare(
      "SELECT id FROM users WHERE username = ? OR email = ? LIMIT 1"
    ).bind(username, email).first();

    if (existing) {
      return json({
        success: false,
        message: "That username or email is already registered."
      }, 409);
    }

    const userId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const passwordHash = await hashPassword(password);

    await env.DB.prepare(`
      INSERT INTO users
        (id, username, email, password_hash, nationality, gender, date_of_birth, profile_visibility, email_verified, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).bind(userId, username, email, passwordHash, nationality || null, gender || null, dateOfBirth || null,
      JSON.stringify({ display_name: "verified", profile_picture: "verified", bio: "verified", nationality: "private", gender: "private", age: "private", residence: "private", languages: "private", interests: "private", occupation: "private" }), now, now).run();

    const verification = await createCode(env, userId, "signup");

    const delivery = await sendEmail(
      env,
      email,
      "Verify your AcumenFx account",
      `Hello ${username}, your AcumenFx verification code is ${verification.code}. It expires in 10 minutes.`
    );

    if (!delivery.ok) {
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM verification_codes WHERE id = ?"
        ).bind(verification.id),
        env.DB.prepare(
          "DELETE FROM users WHERE id = ?"
        ).bind(userId)
      ]);

      return json({
        success: false,
        message: "We could not send the verification email. Check the email service configuration."
      }, 502);
    }

    return json({
      success: true,
      message: "Account created. Check your email for your verification code.",
      verification_required: true
    }, 201);

  } catch {
    return json({
      success: false,
      message: "Registration could not be completed. Please try again."
    }, 500);
  }
}

async function verifyEmail(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").trim();

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !/^\d{6}$/.test(code)
  ) {
    return json({
      success: false,
      message: "Enter a valid email address and six-digit code."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "verify")) {
      return json({
        success: false,
        message: "Too many verification attempts. Please try again later."
      }, 429);
    }

    const user = await env.DB.prepare(
      "SELECT id, email_verified FROM users WHERE email = ?"
    ).bind(email).first();

    if (!user) {
      return json({
        success: false,
        message: "Invalid or expired verification code."
      }, 400);
    }

    if (user.email_verified === 1) {
      return json({
        success: true,
        message: "Your email is already verified."
      });
    }

    const now = Math.floor(Date.now() / 1000);

    const verification = await env.DB.prepare(`
      SELECT id, code_hash
      FROM verification_codes
      WHERE user_id = ?
        AND purpose = 'signup'
        AND expires_at > ?
      ORDER BY created_at DESC
      LIMIT 1
    `).bind(user.id, now).first();

    if (!verification) {
      return json({
        success: false,
        message: "Invalid or expired verification code."
      }, 400);
    }

    const submittedHash = await sha256(user.id + ":" + code);

    if (submittedHash !== verification.code_hash) {
      return json({
        success: false,
        message: "Invalid or expired verification code."
      }, 400);
    }

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?"
      ).bind(now, user.id),

      env.DB.prepare(
        "DELETE FROM verification_codes WHERE user_id = ? AND purpose = 'signup'"
      ).bind(user.id)
    ]);

    return json({
      success: true,
      message: "Your email has been verified successfully."
    });

  } catch {
    return json({
      success: false,
      message: "Email verification could not be completed."
    }, 500);
  }
}

async function resendVerification(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ success: false, message: "Enter a valid email address." }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "resend")) {
      return json({
        success: false,
        message: "Too many requests. Please try again later."
      }, 429);
    }

    const user = await env.DB.prepare(
      "SELECT id, username, email_verified FROM users WHERE email = ?"
    ).bind(email).first();

    if (!user || user.email_verified === 1) {
      return json({
        success: true,
        message: "If the account needs verification, a new code will be sent."
      });
    }

    const verification = await createCode(env, user.id, "signup");

    const delivery = await sendEmail(
      env,
      email,
      "Your new AcumenFx verification code",
      `Hello ${user.username}, your new verification code is ${verification.code}. It expires in 10 minutes.`
    );

    if (!delivery.ok) {
      await env.DB.prepare(
        "DELETE FROM verification_codes WHERE id = ?"
      ).bind(verification.id).run();

      return json({
        success: false,
        message: "We could not send the email. Please try again later."
      }, 502);
    }

    return json({
      success: true,
      message: "A new verification code has been sent."
    });

  } catch {
    return json({
      success: false,
      message: "The request could not be completed."
    }, 500);
  }
}

async function login(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const identity = String(body.identity || "").trim();
  const password = String(body.password || "");

  if (!identity || !password || password.length > 128) {
    return json({
      success: false,
      message: "Enter your username or email and password."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "login")) {
      return json({
        success: false,
        message: "Too many sign-in attempts. Please try again later."
      }, 429);
    }

    const user = await env.DB.prepare(`
      SELECT id, username, email, password_hash, email_verified
      FROM users
      WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
      LIMIT 1
    `).bind(identity, identity.toLowerCase()).first();

    if (!user || !await checkPassword(password, user.password_hash)) {
      return json({
        success: false,
        message: "Incorrect username/email or password."
      }, 401);
    }

    if (user.email_verified !== 1) {
      return json({
        success: false,
        message: "Please verify your email address before signing in.",
        verification_required: true
      }, 403);
    }

    const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const tokenHash = await sha256(token);
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + SESSION_DAYS * 86400;

    await env.DB.prepare(
      "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
    ).bind(tokenHash, user.id, expiresAt, now).run();

    return json({
      success: true,
      message: "You are signed in.",
      token,
      expires_at: expiresAt,
      user: {
        username: user.username,
        email: user.email
      }
    });

  } catch {
    return json({
      success: false,
      message: "Sign-in could not be completed. Please try again."
    }, 500);
  }
}

function getBearerToken(request) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]+)$/i);
  return match ? match[1] : null;
}

async function getSessionUser(request, env) {
  const token = getBearerToken(request);

  if (!token) {
    return null;
  }

  const tokenHash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);

  const result = await env.DB.prepare(`
    SELECT
      users.id,
      users.username,
      users.email,
      users.password_hash,
      users.display_name,
      users.profile_picture,
      users.bio,
      users.nationality,
      users.gender,
      users.date_of_birth,
      users.residence,
      users.languages,
      users.interests,
      users.occupation,
      users.profile_visibility,
      users.email_verified,
      users.created_at,
      users.updated_at
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.id = ?
      AND sessions.expires_at > ?
      AND users.email_verified = 1
    LIMIT 1
  `).bind(tokenHash, now).first();

  return result || null;
}

function publicProfile(user) {
  return {
    username: user.username,
    email: user.email,
    display_name: user.display_name || null,
    profile_picture: user.profile_picture || null,
    bio: user.bio || "",
    nationality: user.nationality || "",
    gender: user.gender || "",
    date_of_birth: user.date_of_birth || "",
    residence: user.residence || "",
    languages: user.languages || "",
    interests: user.interests || "",
    occupation: user.occupation || "",
    profile_visibility: (() => { try { return JSON.parse(user.profile_visibility || "{}"); } catch { return {}; } })(),
    email_verified: user.email_verified === 1,
    created_at: user.created_at,
    updated_at: user.updated_at
  };
}

async function profile(request, env) {
  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    return json({
      success: true,
      user: publicProfile(user)
    });

  } catch {
    return json({
      success: false,
      message: "Your profile could not be loaded."
    }, 500);
  }
}

function normalizeLibraryArray(value, limit = null) {
  if (!Array.isArray(value)) {
    return null;
  }

  const list = limit === null ? value : value.slice(0, limit);
  return list.every(item => item && typeof item === "object" && !Array.isArray(item))
    ? list
    : null;
}

async function library(request, env) {
  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    if (request.method === "GET") {
      const row = await env.DB.prepare(`
        SELECT watchlist, history
        FROM account_library
        WHERE user_id = ?
        LIMIT 1
      `).bind(user.id).first();

      let watchlist = [];
      let history = [];

      if (row) {
        try {
          watchlist = normalizeLibraryArray(JSON.parse(row.watchlist));
          history = normalizeLibraryArray(JSON.parse(row.history), 30);
        } catch {
          return json({
            success: false,
            message: "Your saved library could not be read."
          }, 500);
        }

        if (!watchlist || !history) {
          return json({
            success: false,
            message: "Your saved library format is invalid."
          }, 500);
        }
      }

      return json({
        success: true,
        library: { watchlist, history }
      });
    }

    let data;
    try {
      data = await request.json();
    } catch {
      return json({
        success: false,
        message: "The saved library payload is invalid."
      }, 400);
    }

    const watchlist = normalizeLibraryArray(data?.watchlist);
    const history = normalizeLibraryArray(data?.history, 30);

    if (!watchlist || !history) {
      return json({
        success: false,
        message: "The saved library must contain watchlist and history arrays."
      }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`
      INSERT INTO account_library (user_id, watchlist, history, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        watchlist = excluded.watchlist,
        history = excluded.history,
        updated_at = excluded.updated_at
    `).bind(
      user.id,
      JSON.stringify(watchlist),
      JSON.stringify(history),
      now
    ).run();

    return json({
      success: true,
      library: { watchlist, history }
    });
  } catch {
    return json({
      success: false,
      message: "Your saved library could not be loaded or updated."
    }, 500);
  }
}

function sanitizeDisplayName(value) {
  if (value === null) {
    return { valid: true, value: null };
  }

  if (typeof value !== "string") {
    return { valid: false };
  }

  const displayName = value
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (Array.from(displayName).length > 50) {
    return { valid: false };
  }

  return {
    valid: true,
    value: displayName || null
  };
}

async function updateDisplayName(request, env) {
  const body = await readBody(request);

  if (!body || !Object.prototype.hasOwnProperty.call(body, "display_name")) {
    return json({
      success: false,
      message: "Enter a display name."
    }, 400);
  }

  const displayName = sanitizeDisplayName(body.display_name);

  if (!displayName.valid) {
    return json({
      success: false,
      message: "Display name must be a string of 50 characters or fewer."
    }, 400);
  }

  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(`
      UPDATE users
      SET display_name = ?, updated_at = ?
      WHERE id = ?
    `).bind(displayName.value, now, user.id).run();

    const updatedUser = await env.DB.prepare(`
      SELECT
        id,
        username,
        email,
        display_name,
        profile_picture,
        bio,
        email_verified,
        created_at,
        updated_at
      FROM users
      WHERE id = ?
    `).bind(user.id).first();

    if (!updatedUser) {
      return json({
        success: false,
        message: "Your profile could not be updated."
      }, 500);
    }

    return json({
      success: true,
      message: "Your display name has been updated.",
      user: publicProfile(updatedUser)
    });

  } catch {
    return json({
      success: false,
      message: "Your profile could not be updated."
    }, 500);
  }
}

async function updateMemberProfile(request, env) {
  const body = await readBody(request);
  if (!body || typeof body !== "object") return json({ success: false, message: "Invalid profile details." }, 400);
  const user = await getSessionUser(request, env);
  if (!user) return json({ success: false, message: "Your session is invalid or expired. Please sign in again." }, 401);
  const fields = ["nationality", "gender", "date_of_birth", "residence", "languages", "interests", "occupation", "bio"];
  const values = {};
  for (const field of fields) {
    const value = String(body[field] || "").normalize("NFKC").replace(/[\\u0000-\\u001F\\u007F]/g, "").trim();
    if (value.length > (field === "bio" ? 300 : 120)) return json({ success: false, message: "One of your profile fields is too long." }, 400);
    values[field] = value || null;
  }
  if (values.date_of_birth && (!/^\\d{4}-\\d{2}-\\d{2}$/.test(values.date_of_birth) || Number.isNaN(Date.parse(values.date_of_birth)) || values.date_of_birth > new Date().toISOString().slice(0,10))) return json({ success: false, message: "Enter a valid date of birth." }, 400);
  const allowed = ["everyone", "verified", "friends", "friends_of_friends", "custom", "private"];
  const profileFields = ["display_name", "profile_picture", "bio", "nationality", "gender", "age", "residence", "languages", "interests", "occupation"];
  const visibility = {};
  const selected = body.visibility_members && typeof body.visibility_members === "object" ? body.visibility_members : {};
  for (const field of profileFields) {
    const rule = String(body.profile_visibility?.[field] || (["display_name", "profile_picture", "bio"].includes(field) ? "verified" : "private"));
    if (!allowed.includes(rule)) return json({ success: false, message: "Choose a valid privacy setting for " + field + "." }, 400);
    visibility[field] = rule;
  }
  const statements = [env.DB.prepare("UPDATE users SET nationality = ?, gender = ?, date_of_birth = ?, residence = ?, languages = ?, interests = ?, occupation = ?, bio = ?, profile_visibility = ?, updated_at = ? WHERE id = ?").bind(values.nationality, values.gender, values.date_of_birth, values.residence, values.languages, values.interests, values.occupation, values.bio, JSON.stringify(visibility), Math.floor(Date.now()/1000), user.id)];
  statements.push(env.DB.prepare("DELETE FROM profile_visibility_members WHERE owner_user_id = ?").bind(user.id));
  for (const field of profileFields) {
    if (visibility[field] !== "custom") continue;
    const names = Array.isArray(selected[field]) ? [...new Set(selected[field].map(v => String(v || "").trim().replace(/^@/, "").toLowerCase()))] : [];
    if (!names.length || names.length > 50 || names.some(v => !/^[a-z0-9_.-]{3,20}$/.test(v))) return json({ success: false, message: "For selected-member privacy, enter 1 to 50 usernames for " + field + "." }, 400);
    const marks = names.map(() => "?").join(",");
    const found = await env.DB.prepare("SELECT id FROM users WHERE email_verified = 1 AND lower(username) IN (" + marks + ")").bind(...names).all();
    if ((found.results || []).length !== names.length) return json({ success: false, message: "One or more selected members could not be found." }, 400);
    for (const row of found.results) if (row.id !== user.id) statements.push(env.DB.prepare("INSERT OR IGNORE INTO profile_visibility_members (owner_user_id, field_name, viewer_user_id) VALUES (?, ?, ?)").bind(user.id, field, row.id));
  }
  try {
    await env.DB.batch(statements);
    const updated = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
    return json({ success: true, message: "Your profile and privacy settings have been saved.", user: publicProfile(updated) });
  } catch {
    return json({ success: false, message: "Your profile could not be saved. Please try again." }, 500);
  }
}

async function updateBio(request, env) {
  const body = await readBody(request);
  if (!body || typeof body.bio !== "string") return json({ success: false, message: "Enter a short biography." }, 400);
  const bio = body.bio.normalize("NFKC").replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (bio.length > 300) return json({ success: false, message: "Your biography must be 300 characters or fewer." }, 400);
  const user = await getSessionUser(request, env);
  if (!user) return json({ success: false, message: "Your session is invalid or expired. Please sign in again." }, 401);
  try {
    await env.DB.prepare("UPDATE users SET bio = ?, updated_at = ? WHERE id = ?")
      .bind(bio || null, Math.floor(Date.now() / 1000), user.id).run();
    return json({ success: true, message: "Your biography has been updated.", bio });
  } catch {
    return json({ success: false, message: "Your biography could not be updated." }, 500);
  }
}

async function updateProfilePicture(request, env) {
  const body = await readBody(request);

  if (!body || !Object.prototype.hasOwnProperty.call(body, "profile_picture")) {
    return json({
      success: false,
      message: "Choose a profile picture first."
    }, 400);
  }

  const profilePicture = body.profile_picture;
  const validPicture = typeof profilePicture === "string"
    && /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(profilePicture)
    && profilePicture.length <= 500000;

  if (!validPicture) {
    return json({
      success: false,
      message: "The profile picture is invalid or too large."
    }, 400);
  }

  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(`
      UPDATE users
      SET profile_picture = ?, updated_at = ?
      WHERE id = ?
    `).bind(profilePicture, now, user.id).run();

    const updatedUser = await env.DB.prepare(`
      SELECT
        id,
        username,
        email,
        display_name,
        profile_picture,
        email_verified,
        created_at,
        updated_at
      FROM users
      WHERE id = ?
    `).bind(user.id).first();

    if (!updatedUser) {
      return json({
        success: false,
        message: "Your profile picture could not be saved."
      }, 500);
    }

    return json({
      success: true,
      message: "Your profile picture has been updated.",
      user: publicProfile(updatedUser)
    });

  } catch {
    return json({
      success: false,
      message: "Your profile picture could not be saved."
    }, 500);
  }
}

async function removeProfilePicture(request, env) {
  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(`
      UPDATE users
      SET profile_picture = NULL, updated_at = ?
      WHERE id = ?
    `).bind(now, user.id).run();

    const updatedUser = await env.DB.prepare(`
      SELECT
        id,
        username,
        email,
        display_name,
        profile_picture,
        email_verified,
        created_at,
        updated_at
      FROM users
      WHERE id = ?
    `).bind(user.id).first();

    return json({
      success: true,
      message: "Your profile picture has been removed.",
      user: publicProfile(updatedUser)
    });

  } catch {
    return json({
      success: false,
      message: "Your profile picture could not be removed."
    }, 500);
  }
}

async function listSessions(request, env) {
  try {
    const token = getBearerToken(request);
    const user = await getSessionUser(request, env);

    if (!token || !user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    const now = Math.floor(Date.now() / 1000);
    const currentHash = await sha256(token);

    await env.DB.prepare(`
      DELETE FROM sessions
      WHERE user_id = ? AND expires_at <= ?
    `).bind(user.id, now).run();

    const result = await env.DB.prepare(`
      SELECT id, created_at, expires_at
      FROM sessions
      WHERE user_id = ? AND expires_at > ?
      ORDER BY created_at DESC
    `).bind(user.id, now).all();

    const sessions = (result.results || []).map(session => ({
      current: session.id === currentHash,
      created_at: session.created_at,
      expires_at: session.expires_at
    }));

    return json({
      success: true,
      sessions
    });

  } catch {
    return json({
      success: false,
      message: "Your signed-in devices could not be loaded."
    }, 500);
  }
}

async function logoutOtherDevices(request, env) {
  try {
    const token = getBearerToken(request);
    const user = await getSessionUser(request, env);

    if (!token || !user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    const currentHash = await sha256(token);

    await env.DB.prepare(`
      DELETE FROM sessions
      WHERE user_id = ? AND id <> ?
    `).bind(user.id, currentHash).run();

    return json({
      success: true,
      message: "Other signed-in devices have been signed out."
    });

  } catch {
    return json({
      success: false,
      message: "Other signed-in devices could not be signed out."
    }, 500);
  }
}

async function logoutAllDevices(request, env) {
  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    await env.DB.prepare(
      "DELETE FROM sessions WHERE user_id = ?"
    ).bind(user.id).run();

    return json({
      success: true,
      message: "All devices have been signed out."
    });

  } catch {
    return json({
      success: false,
      message: "All devices could not be signed out."
    }, 500);
  }
}

async function deleteAccount(request, env) {
  const body = await readBody(request);

  if (!body || typeof body.current_password !== "string" ||
      !body.current_password || body.current_password.length > 128) {
    return json({
      success: false,
      message: "Enter your current password."
    }, 400);
  }

  try {
    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    if (!await checkPassword(body.current_password, user.password_hash)) {
      return json({
        success: false,
        message: "Your current password is incorrect."
      }, 401);
    }

    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM sessions WHERE user_id = ?"
      ).bind(user.id),
      env.DB.prepare(
        "DELETE FROM verification_codes WHERE user_id = ?"
      ).bind(user.id),
      env.DB.prepare(
        "DELETE FROM account_library WHERE user_id = ?"
      ).bind(user.id),
      env.DB.prepare(
        "DELETE FROM users WHERE id = ?"
      ).bind(user.id)
    ]);

    return json({
      success: true,
      message: "Your account has been permanently deleted."
    });

  } catch {
    return json({
      success: false,
      message: "Your account could not be deleted."
    }, 500);
  }
}

async function updateUsername(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const username = String(body.username || "").trim();
  const currentPassword = String(body.current_password || "");

  if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(username) ||
      !currentPassword || currentPassword.length > 128) {
    return json({
      success: false,
      message: "Enter a valid username and your current password."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "change-username")) {
      return json({
        success: false,
        message: "Too many username change attempts. Please try again later."
      }, 429);
    }

    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    if (!await checkPassword(currentPassword, user.password_hash)) {
      return json({
        success: false,
        message: "Your current password is incorrect."
      }, 401);
    }

    const existing = await env.DB.prepare(
      "SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id <> ?"
    ).bind(username, user.id).first();

    if (existing) {
      return json({
        success: false,
        message: "That username is already in use."
      }, 409);
    }

    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "UPDATE users SET username = ?, updated_at = ? WHERE id = ?"
    ).bind(username, now, user.id).run();

    const updatedUser = await env.DB.prepare(`
      SELECT id, username, email, display_name, profile_picture, email_verified,
        created_at, updated_at
      FROM users
      WHERE id = ?
    `).bind(user.id).first();

    return json({
      success: true,
      message: "Your username has been updated.",
      user: publicProfile(updatedUser)
    });

  } catch {
    return json({
      success: false,
      message: "Your username could not be updated."
    }, 500);
  }
}

async function updateEmail(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const currentPassword = String(body.current_password || "");

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !currentPassword ||
    currentPassword.length > 128
  ) {
    return json({
      success: false,
      message: "Enter a valid email address and your current password."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "change-email")) {
      return json({
        success: false,
        message: "Too many email change attempts. Please try again later."
      }, 429);
    }

    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    if (!await checkPassword(currentPassword, user.password_hash)) {
      return json({
        success: false,
        message: "Your current password is incorrect."
      }, 401);
    }

    const existing = await env.DB.prepare(
      "SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id <> ?"
    ).bind(email, user.id).first();

    if (existing) {
      return json({
        success: false,
        message: "That email address is already in use."
      }, 409);
    }

    const verification = await createCode(env, user.id, "signup");
    const delivery = await sendEmail(
      env,
      email,
      "Verify your new AcumenFx email",
      `Hello ${user.username}, your AcumenFx verification code is ${verification.code}. It expires in 10 minutes.`
    );

    if (!delivery.ok) {
      await env.DB.prepare(
        "DELETE FROM verification_codes WHERE id = ?"
      ).bind(verification.id).run();

      return json({
        success: false,
        message: "We could not send the verification email. Please try again."
      }, 502);
    }

    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch([
      env.DB.prepare(`
        UPDATE users
        SET email = ?, email_verified = 0, updated_at = ?
        WHERE id = ?
      `).bind(email, now, user.id),
      env.DB.prepare(
        "DELETE FROM sessions WHERE user_id = ?"
      ).bind(user.id)
    ]);

    return json({
      success: true,
      message: "Your email has been changed. Verify the new address to sign in.",
      verification_required: true,
      email
    });

  } catch {
    return json({
      success: false,
      message: "Your email could not be changed."
    }, 500);
  }
}

async function updatePassword(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const currentPassword = String(body.current_password || "");
  const newPassword = String(body.new_password || "");

  if (
    !currentPassword ||
    currentPassword.length > 128 ||
    newPassword.length < 8 ||
    newPassword.length > 128
  ) {
    return json({
      success: false,
      message: "Enter your current password and a new password between 8 and 128 characters."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "change-password")) {
      return json({
        success: false,
        message: "Too many password change attempts. Please try again later."
      }, 429);
    }

    const user = await getSessionUser(request, env);

    if (!user) {
      return json({
        success: false,
        message: "Your session is invalid or expired. Please sign in again."
      }, 401);
    }

    if (!await checkPassword(currentPassword, user.password_hash)) {
      return json({
        success: false,
        message: "Your current password is incorrect."
      }, 401);
    }

    const passwordHash = await hashPassword(newPassword);
    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?"
      ).bind(passwordHash, now, user.id),
      env.DB.prepare(
        "DELETE FROM sessions WHERE user_id = ?"
      ).bind(user.id)
    ]);

    return json({
      success: true,
      message: "Your password has been changed. Please sign in again."
    });

  } catch {
    return json({
      success: false,
      message: "Your password could not be changed."
    }, 500);
  }
}

async function logout(request, env) {
  try {
    const token = getBearerToken(request);

    if (token) {
      const tokenHash = await sha256(token);

      await env.DB.prepare(
        "DELETE FROM sessions WHERE id = ?"
      ).bind(tokenHash).run();
    }

    return json({
      success: true,
      message: "You have been signed out."
    });

  } catch {
    return json({
      success: false,
      message: "Sign-out could not be completed."
    }, 500);
  }
}

async function forgotPassword(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ success: false, message: "Enter a valid email address." }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "forgot", 5)) {
      return json({
        success: false,
        message: "Too many requests. Please try again later."
      }, 429);
    }

    // Second limit keyed on the submitted address, applied before the account
    // lookup so registered and unregistered addresses behave identically.
    if (!await bumpRateLimit(env, "forgot-email:" + await sha256(email), 3)) {
      return json({
        success: false,
        message: "Too many requests. Please try again later."
      }, 429);
    }

    const user = await env.DB.prepare(
      "SELECT id, username, email_verified FROM users WHERE email = ?"
    ).bind(email).first();

    if (user) {
      const reset = await createCode(env, user.id, "reset");

      const delivery = await sendEmail(
        env,
        email,
        "Reset your AcumenFx password",
        `Hello ${user.username}, your AcumenFx password reset code is ${reset.code}. It expires in 10 minutes (at ${new Date(reset.expiresAt * 1000).toUTCString()}). If you did not request this, you can ignore this email.`
      );

      if (!delivery.ok) {
        await env.DB.prepare(
          "DELETE FROM verification_codes WHERE id = ?"
        ).bind(reset.id).run();

        return json({
          success: false,
          message: "The reset email could not be sent. Please try again later."
        }, 502);
      }

      console.log("forgot: reset code issued and email accepted", {
        messageId: delivery.messageId
      });
    }

    return json({
      success: true,
      message: "If a verified account exists for that email, a password reset code will be sent."
    });

  } catch (error) {
    console.error("forgot: unexpected failure", { error: String(error) });

    return json({
      success: false,
      message: "The password reset request could not be completed."
    }, 500);
  }
}

async function resetPassword(request, env) {
  const body = await readBody(request);

  if (!body) {
    return json({ success: false, message: "Invalid request." }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.code || "").trim();
  const password = String(body.password || "");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return json({
      success: false,
      message: "Enter a valid email address and six-digit reset code."
    }, 400);
  }

  if (password.length < 8 || password.length > 128) {
    return json({
      success: false,
      message: "Your new password must be between 8 and 128 characters."
    }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "reset")) {
      return json({
        success: false,
        message: "Too many reset attempts. Please try again later."
      }, 429);
    }

    const user = await env.DB.prepare(
      "SELECT id FROM users WHERE email = ?"
    ).bind(email).first();

    if (!user) {
      return json({
        success: false,
        message: "Invalid or expired reset code."
      }, 400);
    }

    const now = Math.floor(Date.now() / 1000);

    const reset = await env.DB.prepare(`
      SELECT id, code_hash
      FROM verification_codes
      WHERE user_id = ?
        AND purpose = 'reset'
        AND expires_at > ?
      ORDER BY created_at DESC
      LIMIT 1
    `).bind(user.id, now).first();

    if (!reset || await sha256(user.id + ":" + code) !== reset.code_hash) {
      return json({
        success: false,
        message: "Invalid or expired reset code."
      }, 400);
    }

    const passwordHash = await hashPassword(password);

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?"
      ).bind(passwordHash, now, user.id),

      env.DB.prepare(
        "DELETE FROM verification_codes WHERE user_id = ?"
      ).bind(user.id),

      env.DB.prepare(
        "DELETE FROM sessions WHERE user_id = ?"
      ).bind(user.id)
    ]);

    return json({
      success: true,
      message: "Your password has been reset. Please sign in with your new password."
    });

  } catch (error) {
    console.error("reset: unexpected failure", { error: String(error) });

    return json({
      success: false,
      message: "The password could not be reset. Please try again."
    }, 500);
  }
}


async function communityComments(request, env, url) {
  const type = String(url.searchParams.get("type") || "").trim().toLowerCase();
  const targetId = String(url.searchParams.get("target_id") || "").trim();
  if (!["movie", "tv", "football"].includes(type) || !targetId || targetId.length > 160) {
    return json({ success: false, message: "This discussion could not be identified. Please refresh and try again." }, 400);
  }
  const tokenHeader = request.headers.get("Authorization");
  const user = tokenHeader ? await getSessionUser(request, env) : null;
  if (tokenHeader && !user) return json({ success: false, message: "Please sign in again." }, 401);

  if (request.method === "GET") {
    try {
      const result = await env.DB.prepare(`
        SELECT c.id, c.parent_id, c.author_name, c.body, c.created_at, c.edited_at,
               c.media_id, cm.content_type AS media_content_type, cm.original_name AS media_original_name, c.content_type,
               u.username, c.user_id
        FROM community_comments c
        LEFT JOIN users u ON u.id = c.user_id
        LEFT JOIN community_media cm ON cm.id = c.media_id
        WHERE c.content_type = ? AND c.target_id = ? AND c.status = 'visible'
        ORDER BY c.id ASC LIMIT 200
      `).bind(type, targetId).all();
      return json({ success: true, comments: (result.results || []).map(c => ({ ...c, is_mine: Boolean(user && c.user_id === user.id) })) });
    } catch {
      return json({ success: false, message: "Comments could not be loaded." }, 500);
    }
  }

  const body = await readBody(request);
  const action = String(body?.action || "create");
  const now = Math.floor(Date.now() / 1000);
  if (action === "edit" || action === "delete") {
    if (!user) return json({ success: false, message: "Sign in to manage your comment." }, 401);
    const id = Number(body?.comment_id);
    if (!Number.isSafeInteger(id) || id < 1) return json({ success: false, message: "Invalid comment." }, 400);
    const existing = await env.DB.prepare(`
      SELECT id, user_id, created_at FROM community_comments
      WHERE id = ? AND content_type = ? AND target_id = ? AND status = 'visible'
    `).bind(id, type, targetId).first();
    if (!existing || existing.user_id !== user.id) return json({ success: false, message: "You can only manage your own comment." }, 403);
    if (action === "edit" && now - Number(existing.created_at) > 50) return json({ success: false, message: "Comments can only be edited during the first 50 seconds." }, 403);
    if (action === "delete") {
      await env.DB.prepare("UPDATE community_comments SET parent_id = NULL WHERE parent_id = ?").bind(id).run();
      await env.DB.prepare("UPDATE community_comments SET status = 'hidden', body = 'This comment was deleted.' WHERE id = ?").bind(id).run();
      return json({ success: true, message: "Comment deleted." });
    }
    const message = String(body?.body || "").trim();
    if (!message || message.length > 1000) return json({ success: false, message: "Write up to 1,000 characters." }, 400);
    await env.DB.prepare("UPDATE community_comments SET body = ?, edited_at = ? WHERE id = ?").bind(message, now, id).run();
    return json({ success: true, message: "Comment updated." });
  }

  const message = String(body?.body || "").trim();
  const title = String(body?.target_title || "").trim().slice(0, 160);
  const mediaId = String(body?.media_id || "").trim() || null;
  const parentId = body?.parent_id ? Number(body.parent_id) : null;
  if ((!message && !mediaId) || message.length > 1000) return json({ success: false, message: "Write a comment or attach a photo/video (up to 1,000 characters)." }, 400);
  if (mediaId) {
    const media = await env.DB.prepare("SELECT id FROM community_media WHERE id = ? AND owner_user_id = ?").bind(mediaId, user?.id || "").first();
    if (!media || !user) return json({ success: false, message: "That attachment is not available to your account." }, 403);
  }
  if (parentId !== null) {
    if (!Number.isSafeInteger(parentId) || parentId < 1) return json({ success: false, message: "Invalid reply target." }, 400);
    const parent = await env.DB.prepare("SELECT id FROM community_comments WHERE id = ? AND content_type = ? AND target_id = ? AND status = 'visible'").bind(parentId, type, targetId).first();
    if (!parent) return json({ success: false, message: "That comment is no longer available." }, 404);
  }
  if (!await checkRateLimit(request, env, "community-comment", 8)) return json({ success: false, message: "Too many comments. Please wait a little and try again." }, 429);
  const authorName = user
    ? String(user.display_name || user.username || "Member").trim().slice(0, 40)
    : String(body?.guest_name || "Guest").trim().replace(/[<>]/g, "").slice(0, 24) || "Guest";
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = await sha256(ip);
  try {
    await env.DB.prepare(`
      INSERT INTO community_comments
        (content_type, target_id, target_title, author_name, user_id, body, ip_hash, status, created_at, parent_id, media_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)
    `).bind(type, targetId, title, authorName, user?.id || null, message, ipHash, now, parentId, mediaId).run();
    return json({ success: true, message: parentId ? "Your reply has been posted." : "Your comment has been posted." });
  } catch {
    return json({ success: false, message: "Your comment could not be posted. Please try again." }, 500);
  }
}

async function canViewCommunityPost(env, postId, viewerId) {
  const viewer = viewerId || "";
  const row = await env.DB.prepare(`
    SELECT p.id
    FROM community_posts p
    WHERE p.id = ? AND p.status = 'visible'
      AND (
        COALESCE(p.audience_v2, p.audience) = 'public'
        OR p.user_id = ?
        OR (? <> '' AND COALESCE(p.audience_v2, p.audience) = 'verified')
        OR (
          ? <> '' AND COALESCE(p.audience_v2, p.audience) = 'friends'
          AND EXISTS (
            SELECT 1 FROM friendships f
            WHERE f.user_low_id = CASE WHEN p.user_id < ? THEN p.user_id ELSE ? END
              AND f.user_high_id = CASE WHEN p.user_id < ? THEN ? ELSE p.user_id END
          )
        )
        OR (
          ? <> '' AND COALESCE(p.audience_v2, p.audience) = 'friends_of_friends'
          AND EXISTS (
            SELECT 1
            FROM friendships author_link
            JOIN friendships viewer_link
              ON (viewer_link.user_low_id = author_link.user_low_id OR viewer_link.user_high_id = author_link.user_low_id
                  OR viewer_link.user_low_id = author_link.user_high_id OR viewer_link.user_high_id = author_link.user_high_id)
            WHERE (author_link.user_low_id = p.user_id OR author_link.user_high_id = p.user_id)
              AND (viewer_link.user_low_id = ? OR viewer_link.user_high_id = ?)
          )
        )
        OR (
          ? <> '' AND COALESCE(p.audience_v2, p.audience) = 'custom'
          AND EXISTS (SELECT 1 FROM community_post_audience_members a WHERE a.post_id = p.id AND a.user_id = ?)
        )
      )
    LIMIT 1
  `).bind(postId, viewer, viewer, viewer, pId(viewer), pId(viewer), pId(viewer), pId(viewer),
    viewer, viewer, viewer, viewer, viewer).first();
  return Boolean(row);
}

function pId(value) { return value; }

async function communityPosts(request, env, url) {
  const tokenHeader = request.headers.get("Authorization");
  let user = null;
  if (tokenHeader) {
    user = await getSessionUser(request, env);
    if (!user) return json({ success: false, message: "Please sign in again." }, 401);
  }

  if (request.method === "GET") {
    const postId = Number(url.searchParams.get("post_id") || 0);
    if (postId) {
      if (!Number.isSafeInteger(postId) || postId < 1) return json({ success: false, message: "Invalid post." }, 400);
      if (!await canViewCommunityPost(env, postId, user?.id)) return json({ success: false, message: "This post is not available to your account." }, 404);
      try {
        const result = await env.DB.prepare(`
          SELECT c.id, c.post_id, c.parent_comment_id, c.author_name, c.body, c.created_at, c.edited_at, c.user_id, c.media_id, cm.content_type AS media_content_type, cm.original_name AS media_original_name, u.username, u.profile_picture
          FROM community_post_comments c
          LEFT JOIN users u ON u.id = c.user_id
          LEFT JOIN community_media cm ON cm.id = c.media_id
          WHERE c.post_id = ? AND c.status = 'visible'
          ORDER BY c.id ASC LIMIT 100
        `).bind(postId).all();
        return json({ success: true, comments: (result.results || []).map(c => ({ ...c, is_mine: Boolean(user && c.user_id === user.id) })) });
      } catch {
        return json({ success: false, message: "Comments could not be loaded." }, 500);
      }
    }

    try {
      const viewer = user?.id || "";
      const result = await env.DB.prepare(`
        SELECT p.id, p.user_id, p.author_name, p.author_username, p.body, p.audience, p.created_at,
               cm.content_type AS media_content_type, cm.original_name AS media_original_name, u.profile_picture,
               (SELECT COUNT(*) FROM community_post_comments c WHERE c.post_id = p.id AND c.status = 'visible') AS comments_count
        FROM community_posts p
        LEFT JOIN users u ON u.id = p.user_id
        LEFT JOIN community_media cm ON cm.id = p.media_id
        WHERE p.status = 'visible' AND (
          COALESCE(p.audience_v2, p.audience) = 'public' OR p.user_id = ?
          OR (? <> '' AND COALESCE(p.audience_v2, p.audience) = 'verified')
          OR (? <> '' AND COALESCE(p.audience_v2, p.audience) = 'friends' AND EXISTS (
            SELECT 1 FROM friendships f
            WHERE f.user_low_id = CASE WHEN p.user_id < ? THEN p.user_id ELSE ? END
              AND f.user_high_id = CASE WHEN p.user_id < ? THEN ? ELSE p.user_id END
          ))
          OR (? <> '' AND COALESCE(p.audience_v2, p.audience) = 'friends_of_friends' AND EXISTS (
            SELECT 1 FROM friendships a
            JOIN friendships v ON
              (v.user_low_id = a.user_low_id OR v.user_high_id = a.user_low_id OR
               v.user_low_id = a.user_high_id OR v.user_high_id = a.user_high_id)
            WHERE (a.user_low_id = p.user_id OR a.user_high_id = p.user_id)
              AND (v.user_low_id = ? OR v.user_high_id = ?)
          ))
          OR (? <> '' AND COALESCE(p.audience_v2, p.audience) = 'custom' AND EXISTS (
            SELECT 1 FROM community_post_audience_members x WHERE x.post_id = p.id AND x.user_id = ?
          ))
        )
        ORDER BY p.id DESC LIMIT 50
      `).bind(viewer, viewer, viewer, viewer, viewer, viewer, viewer, viewer,
        viewer, viewer, viewer, viewer).all();
      return json({ success: true, posts: (result.results || []).map(post => ({ ...post, is_mine: Boolean(user && post.user_id === user.id) })) });
    } catch (error) {
      console.error("community feed read failed", String(error));
      return json({ success: false, message: "The community feed could not be loaded." }, 500);
    }
  }

  const body = await readBody(request);
  const postId = Number(body?.post_id || 0);
  if (postId) {
    const action = String(body?.action || "create");
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(postId) || postId < 1) return json({ success: false, message: "Invalid post." }, 400);
    if (!await canViewCommunityPost(env, postId, user?.id)) return json({ success: false, message: "This post is not available to your account." }, 404);
    if (action === "delete_post") {
      if (!user) return json({ success: false, message: "Sign in to delete your post." }, 401);
      const ownedPost = await env.DB.prepare("SELECT id, user_id FROM community_posts WHERE id = ? AND status = 'visible'").bind(postId).first();
      if (!ownedPost || ownedPost.user_id !== user.id) return json({ success: false, message: "You can only delete your own post." }, 403);
      await env.DB.prepare("UPDATE community_posts SET status = 'hidden', updated_at = ? WHERE id = ? AND user_id = ?").bind(now, postId, user.id).run();
      return json({ success: true, message: "Your post has been deleted." });
    }
    if (action === "edit" || action === "delete") {
      if (!user) return json({ success: false, message: "Sign in to manage your comment." }, 401);
      const id = Number(body?.comment_id);
      const existing = await env.DB.prepare("SELECT id, user_id, created_at FROM community_post_comments WHERE id = ? AND post_id = ? AND status = 'visible'").bind(id, postId).first();
      if (!existing || existing.user_id !== user.id) return json({ success: false, message: "You can only manage your own comment." }, 403);
      if (action === "edit" && now - Number(existing.created_at) > 50) return json({ success: false, message: "Comments can only be edited during the first 50 seconds." }, 403);
      if (action === "delete") {
        await env.DB.prepare("UPDATE community_post_comments SET parent_comment_id = NULL WHERE parent_comment_id = ?").bind(id).run();
        await env.DB.prepare("UPDATE community_post_comments SET status = 'hidden', body = 'This comment was deleted.' WHERE id = ?").bind(id).run();
        return json({ success: true, message: "Comment deleted." });
      }
      const edited = String(body?.body || "").trim();
      if (!edited || edited.length > 1000) return json({ success: false, message: "Write up to 1,000 characters." }, 400);
      await env.DB.prepare("UPDATE community_post_comments SET body = ?, edited_at = ? WHERE id = ?").bind(edited, now, id).run();
      return json({ success: true, message: "Comment updated." });
    }
    const message = String(body?.body || "").trim();
    const parentId = body?.parent_comment_id ? Number(body.parent_comment_id) : null;
    const mediaId = String(body?.media_id || "").trim() || null;
    if (!message && !mediaId) return json({ success: false, message: "Write a comment or attach a photo/video." }, 400);
    if (message.length > 1000) return json({ success: false, message: "Write a comment of up to 1,000 characters." }, 400);
    if (mediaId) {
      if (!user) return json({ success: false, message: "Sign in with a verified account to attach media." }, 401);
      const media = await env.DB.prepare("SELECT id FROM community_media WHERE id = ? AND owner_user_id = ?").bind(mediaId, user.id).first();
      if (!media) return json({ success: false, message: "That attachment is not available to your account." }, 403);
    }
    if (parentId !== null) {
      if (!Number.isSafeInteger(parentId) || parentId < 1) return json({ success: false, message: "Invalid reply target." }, 400);
      const parent = await env.DB.prepare("SELECT id FROM community_post_comments WHERE id = ? AND post_id = ? AND status = 'visible'").bind(parentId, postId).first();
      if (!parent) return json({ success: false, message: "That comment is no longer available." }, 404);
    }
    try {
      if (!await checkRateLimit(request, env, "community-post-comment", 10)) return json({ success: false, message: "Too many comments. Please wait and try again." }, 429);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const ipHash = await sha256(ip);
      const authorName = user ? String(user.display_name || user.username).slice(0, 40) : String(body?.guest_name || "Guest").trim().slice(0, 24) || "Guest";
      await env.DB.prepare(`
        INSERT INTO community_post_comments (post_id, parent_comment_id, user_id, author_name, body, ip_hash, status, created_at, media_id)
        VALUES (?, ?, ?, ?, ?, ?, 'visible', ?, ?)
      `).bind(postId, parentId, user?.id || null, authorName, message || "Shared a photo or video", ipHash, now, mediaId).run();
      return json({ success: true, message: parentId ? "Your reply has been posted." : "Your comment has been posted." });
    } catch {
      return json({ success: false, message: "Your comment could not be posted." }, 500);
    }
  }

  if (!user) return json({ success: false, message: "Sign in with a verified account to publish a post." }, 401);
  const message = String(body?.body || "").trim();
  const mediaId = String(body?.media_id || "").trim() || null;
  const audience = String(body?.audience || "verified");
  const allowedAudiences = ["public", "verified", "friends", "friends_of_friends", "custom", "private"];
  if ((!message && !mediaId) || message.length > 2000) return json({ success: false, message: "Write a post of up to 2,000 characters or attach a photo/video." }, 400);
  if (!allowedAudiences.includes(audience)) return json({ success: false, message: "Choose a valid post audience." }, 400);
  if (mediaId) {
    const media = await env.DB.prepare("SELECT id FROM community_media WHERE id = ? AND owner_user_id = ?").bind(mediaId, user.id).first();
    if (!media) return json({ success: false, message: "That attachment is not available to your account." }, 403);
  }

  try {
    if (!await checkRateLimit(request, env, "community-post-create", 5)) return json({ success: false, message: "Too many posts. Please wait and try again." }, 429);
    let recipientIds = [];
    if (audience === "custom") {
      const usernames = Array.isArray(body?.audience_usernames)
        ? [...new Set(body.audience_usernames.map(v => String(v || "").trim().replace(/^@/, "").toLowerCase()))]
        : [];
      if (!usernames.length || usernames.length > 50 || usernames.some(v => !/^[a-z0-9_]{3,24}$/.test(v))) {
        return json({ success: false, message: "For a custom audience, enter 1 to 50 valid verified usernames." }, 400);
      }
      const marks = usernames.map(() => "?").join(",");
      const found = await env.DB.prepare("SELECT id FROM users WHERE email_verified = 1 AND lower(username) IN (" + marks + ")").bind(...usernames).all();
      if ((found.results || []).length !== usernames.length) return json({ success: false, message: "One or more custom audience members could not be found." }, 400);
      recipientIds = found.results.map(row => row.id).filter(id => id !== user.id);
      if (!recipientIds.length) return json({ success: false, message: "Choose at least one other member for a custom audience." }, 400);
    }
    const now = Math.floor(Date.now() / 1000);
    const authorName = String(user.display_name || user.username).slice(0, 40);
    const created = await env.DB.prepare(`
      INSERT INTO community_posts (user_id, author_name, author_username, body, audience, audience_v2, status, created_at, updated_at, media_id)
      VALUES (?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)
    `).bind(user.id, authorName, user.username, message || "Shared a photo or video",
      ["public", "friends", "friends_of_friends", "custom"].includes(audience) ? audience : "public",
      audience, now, now, mediaId).run();
    const newPostId = created.meta?.last_row_id;
    if (!newPostId) throw new Error("post_id_missing");
    if (recipientIds.length) {
      await env.DB.batch(recipientIds.map(id => env.DB.prepare(
        "INSERT OR IGNORE INTO community_post_audience_members (post_id, user_id) VALUES (?, ?)"
      ).bind(newPostId, id)));
    }
    return json({ success: true, message: "Your post has been published." });
  } catch (error) {
    console.error("community post create failed", String(error));
    return json({ success: false, message: "Your post could not be published." }, 500);
  }
}

async function communityMemberProfile(request, env, url, user) {
  const username = String(url.searchParams.get("username") || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_.-]{3,20}$/.test(username)) return json({ success: false, message: "Enter a valid member username." }, 400);
  try {
    const member = await env.DB.prepare("SELECT id, username, display_name, profile_picture, bio, nationality, gender, date_of_birth, residence, languages, interests, occupation, profile_visibility FROM users WHERE lower(username) = lower(?) AND email_verified = 1 LIMIT 1").bind(username).first();
    if (!member) return json({ success: false, message: "Verified member not found." }, 404);
    const viewerId = user?.id || "";
    let friendship = member.id === viewerId ? "self" : "none";
    let requestId = null;
    if (viewerId && member.id !== viewerId) {
      const pair = [String(viewerId), String(member.id)].sort();
      const accepted = await env.DB.prepare("SELECT 1 AS ok FROM friendships WHERE user_low_id = ? AND user_high_id = ?").bind(pair[0], pair[1]).first();
      if (accepted) friendship = "friends";
      else {
        const pending = await env.DB.prepare("SELECT id, requester_id FROM friend_requests WHERE status = 'pending' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)) LIMIT 1").bind(viewerId, member.id, member.id, viewerId).first();
        if (pending) { friendship = pending.requester_id === viewerId ? "outgoing" : "incoming"; requestId = pending.id; }
      }
    }
    let rules = {};
    try { rules = JSON.parse(member.profile_visibility || "{}"); } catch {}
    const data = {
      display_name: member.display_name || member.username,
      profile_picture: member.profile_picture || null,
      bio: member.bio || "",
      nationality: member.nationality || "",
      gender: member.gender || "",
      age: member.date_of_birth ? Math.max(0, Math.floor((Date.now() - Date.parse(member.date_of_birth + "T00:00:00Z")) / 31557600000)) : "",
      residence: member.residence || "",
      languages: member.languages || "",
      interests: member.interests || "",
      occupation: member.occupation || ""
    };
    const visible = {};
    for (const [field, value] of Object.entries(data)) {
      const rule = rules[field] || (["display_name", "profile_picture", "bio"].includes(field) ? "verified" : "private");
      let allowed = member.id === viewerId || rule === "everyone" || (rule === "verified" && Boolean(viewerId));
      if (rule === "friends") allowed = friendship === "friends";
      if (rule === "friends_of_friends" && viewerId) {
        const shared = await env.DB.prepare("SELECT 1 AS ok FROM friendships a JOIN friendships b ON (b.user_low_id = a.user_low_id OR b.user_high_id = a.user_low_id OR b.user_low_id = a.user_high_id OR b.user_high_id = a.user_high_id) WHERE (a.user_low_id = ? OR a.user_high_id = ?) AND (b.user_low_id = ? OR b.user_high_id = ?) LIMIT 1").bind(member.id, member.id, viewerId, viewerId).first();
        allowed = Boolean(shared);
      }
      if (rule === "custom" && viewerId) {
        const chosen = await env.DB.prepare("SELECT 1 AS ok FROM profile_visibility_members WHERE owner_user_id = ? AND field_name = ? AND viewer_user_id = ?").bind(member.id, field, viewerId).first();
        allowed = Boolean(chosen);
      }
      if (rule === "private") allowed = member.id === viewerId;
      if (allowed) visible[field] = value;
    }
    if (!Object.prototype.hasOwnProperty.call(visible, "display_name")) visible.display_name = member.username;
    return json({ success: true, member: { username: member.username, ...visible, friendship, request_id: requestId } });
  } catch (error) {
    console.error("community member profile failed", String(error));
    return json({ success: false, message: "The member profile could not be loaded." }, 500);
  }
}
async function communityFriends(request, env, user) {
  if (request.method === "GET") {
    try {
      const pairRows = await env.DB.prepare(`
        SELECT u.username, u.display_name, u.profile_picture
        FROM friendships f JOIN users u ON u.id = CASE WHEN f.user_low_id = ? THEN f.user_high_id ELSE f.user_low_id END
        WHERE f.user_low_id = ? OR f.user_high_id = ? ORDER BY u.username
      `).bind(user.id, user.id, user.id).all();
      const incoming = await env.DB.prepare(`
        SELECT r.id, u.username, u.display_name, u.profile_picture, r.created_at
        FROM friend_requests r JOIN users u ON u.id = r.requester_id
        WHERE r.addressee_id = ? AND r.status = 'pending' ORDER BY r.id DESC LIMIT 50
      `).bind(user.id).all();
      const outgoing = await env.DB.prepare(`
        SELECT r.id, u.username, u.display_name, r.created_at
        FROM friend_requests r JOIN users u ON u.id = r.addressee_id
        WHERE r.requester_id = ? AND r.status = 'pending' ORDER BY r.id DESC LIMIT 50
      `).bind(user.id).all();
      return json({ success: true, friends: pairRows.results || [], incoming: incoming.results || [], outgoing: outgoing.results || [] });
    } catch {
      return json({ success: false, message: "Your friends could not be loaded." }, 500);
    }
  }

  const body = await readBody(request);
  if (body?.action === "request") {
    if (!await checkRateLimit(request, env, "community-friend-request:" + user.id, 10)) {
      return json({ success: false, message: "Too many friend requests. Please wait and try again." }, 429);
    }
    const username = String(body.username || "").trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) return json({ success: false, message: "Enter a valid username." }, 400);
    const target = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?) AND email_verified = 1 LIMIT 1").bind(username).first();
    if (!target || target.id === user.id) return json({ success: false, message: "That member cannot receive this friend request." }, 404);
    const pair = [String(user.id), String(target.id)].sort();
    const exists = await env.DB.prepare("SELECT 1 AS ok FROM friendships WHERE user_low_id = ? AND user_high_id = ?").bind(pair[0], pair[1]).first();
    if (exists) return json({ success: false, message: "You are already friends." }, 409);
    const pending = await env.DB.prepare("SELECT id, requester_id FROM friend_requests WHERE status = 'pending' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)) LIMIT 1").bind(user.id,target.id,target.id,user.id).first();
    if (pending) return json({ success: false, message: pending.requester_id === user.id ? "Your friend request is already pending." : "This member has already sent you a request. Open your incoming requests to accept it." }, 409);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO friend_requests (requester_id, addressee_id, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)").bind(user.id,target.id,now,now).run();
    return json({ success: true, message: "Friend request sent." });
  }
  if (body?.action === "respond") {
    const requestId = Number(body.request_id);
    const decision = String(body.decision || "");
    if (!Number.isSafeInteger(requestId) || requestId < 1 || !["accept","decline"].includes(decision)) return json({ success: false, message: "Invalid friend request response." }, 400);
    const requestRow = await env.DB.prepare("SELECT id, requester_id, addressee_id FROM friend_requests WHERE id = ? AND status = 'pending' AND addressee_id = ?").bind(requestId,user.id).first();
    if (!requestRow) return json({ success: false, message: "That friend request is no longer available." }, 404);
    const now = Math.floor(Date.now() / 1000);
    if (decision === "accept") {
      const pair = [String(user.id),String(requestRow.requester_id)].sort();
      await env.DB.prepare("INSERT OR IGNORE INTO friendships (user_low_id, user_high_id, created_at) VALUES (?, ?, ?)").bind(pair[0],pair[1],now).run();
    }
    await env.DB.prepare("UPDATE friend_requests SET status = ?, updated_at = ? WHERE id = ?").bind(decision === "accept" ? "accepted" : "declined",now,requestId).run();
    return json({ success: true, message: decision === "accept" ? "Friend request accepted." : "Friend request declined." });
  }
  return json({ success: false, message: "Unsupported friends action." }, 400);
}

async function reportCommunityPost(request, env) {
  const body = await readBody(request);
  const postId = Number(body?.post_id);
  const reason = String(body?.reason || "Other").trim().slice(0, 80);
  if (!Number.isSafeInteger(postId) || postId < 1) {
    return json({ success: false, message: "Invalid post." }, 400);
  }
  try {
    if (!await checkRateLimit(request, env, "community-post-report", 5)) {
      return json({ success: false, message: "Too many reports. Please try again later." }, 429);
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const reporterHash = await sha256(ip);
    const post = await env.DB.prepare(
      "SELECT id FROM community_posts WHERE id = ? AND status = 'visible'"
    ).bind(postId).first();
    if (!post) return json({ success: false, message: "Post not found." }, 404);
    await env.DB.prepare(`
      INSERT OR IGNORE INTO community_post_reports
        (post_id, reporter_hash, reason, created_at)
      VALUES (?, ?, ?, ?)
    `).bind(postId, reporterHash, reason, Math.floor(Date.now() / 1000)).run();
    return json({ success: true, message: "Thank you. Your report has been recorded." });
  } catch {
    return json({ success: false, message: "The report could not be submitted." }, 500);
  }
}

async function reportCommunityComment(request, env) {
  const body = await readBody(request);
  const commentId = Number(body?.comment_id);
  const reason = String(body?.reason || "Other").trim().slice(0, 80);
  if (!Number.isSafeInteger(commentId) || commentId < 1) {
    return json({ success: false, message: "Invalid comment." }, 400);
  }

  try {
    if (!await checkRateLimit(request, env, "community-report", 5)) {
      return json({ success: false, message: "Too many reports. Please try again later." }, 429);
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const reporterHash = await sha256(ip);
    const comment = await env.DB.prepare(
      "SELECT id FROM community_comments WHERE id = ? AND status = 'visible'"
    ).bind(commentId).first();
    if (!comment) return json({ success: false, message: "Comment not found." }, 404);

    await env.DB.prepare(`
      INSERT OR IGNORE INTO community_comment_reports
        (comment_id, reporter_hash, reason, created_at)
      VALUES (?, ?, ?, ?)
    `).bind(commentId, reporterHash, reason, Math.floor(Date.now() / 1000)).run();

    return json({ success: true, message: "Thank you. Your report has been recorded." });
  } catch {
    return json({ success: false, message: "The report could not be submitted." }, 500);
  }
}


async function requirePrivateMember(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return { response: json({ success: false, message: "Sign in with a verified account to use private messages." }, 401) };
  return { user };
}

async function privateMemberSearch(env, url, user) {
  const q = String(url.searchParams.get("q") || "").trim().replace(/^@/, "");
  if (q.length < 2) return json({ success: true, members: [] });
  try {
    const result = await env.DB.prepare(`
      SELECT username, display_name, profile_picture
      FROM users
      WHERE email_verified = 1 AND id <> ?
        AND (username LIKE ? OR display_name LIKE ?)
      ORDER BY username LIMIT 20
    `).bind(user.id, "%" + q + "%", "%" + q + "%").all();
    return json({ success: true, members: result.results || [] });
  } catch {
    return json({ success: false, message: "Member search is temporarily unavailable." }, 500);
  }
}

async function privateCreateDirect(request, env, user) {
  if (!(await checkRateLimit(request, env, "private-new-chat:" + user.id, 20))) return json({ success: false, message: "Please wait before starting another chat." }, 429);
  const body = await readBody(request);
  const username = String(body?.username || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) return json({ success: false, message: "Enter a valid member username." }, 400);
  try {
    const other = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?) AND email_verified = 1 LIMIT 1").bind(username).first();
    if (!other) return json({ success: false, message: "That verified member could not be found." }, 404);
    if (other.id === user.id) return json({ success: false, message: "You cannot start a chat with yourself." }, 400);
    const dmKey = [String(user.id), String(other.id)].sort().join(":");
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT OR IGNORE INTO private_conversations (kind, owner_user_id, dm_key, created_at) VALUES ('direct', ?, ?, ?)").bind(user.id, dmKey, now).run();
    const conversation = await env.DB.prepare("SELECT id FROM private_conversations WHERE dm_key = ? LIMIT 1").bind(dmKey).first();
    if (!conversation) throw new Error("missing_conversation");
    await env.DB.prepare("INSERT OR IGNORE INTO private_conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(conversation.id, user.id, now).run();
    await env.DB.prepare("INSERT OR IGNORE INTO private_conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(conversation.id, other.id, now).run();
    return json({ success: true, conversation_id: conversation.id });
  } catch {
    return json({ success: false, message: "The private chat could not be started." }, 500);
  }
}

async function privateCreateGroup(request, env, user) {
  if (!(await checkRateLimit(request, env, "private-new-group:" + user.id, 5))) return json({ success: false, message: "Please wait before creating another group." }, 429);
  const body = await readBody(request);
  const name = String(body?.name || "").trim();
  const usernames = Array.isArray(body?.usernames) ? [...new Set(body.usernames.map(v => String(v || "").trim().replace(/^@/, "").toLowerCase()))] : [];
  if (name.length < 2 || name.length > 60) return json({ success: false, message: "Group name must be between 2 and 60 characters." }, 400);
  if (usernames.length < 1 || usernames.length > 20 || usernames.some(v => !/^[a-z0-9_]{3,24}$/.test(v))) return json({ success: false, message: "Enter between 1 and 20 valid usernames, separated by commas." }, 400);
  try {
    const marks = usernames.map(() => "?").join(",");
    const found = await env.DB.prepare("SELECT id, username FROM users WHERE email_verified = 1 AND lower(username) IN (" + marks + ")").bind(...usernames).all();
    if ((found.results || []).length !== usernames.length) return json({ success: false, message: "One or more usernames were not found among verified members." }, 400);
    if ((found.results || []).some(m => m.id === user.id)) return json({ success: false, message: "You are added automatically. Enter the other members' usernames." }, 400);
    const now = Math.floor(Date.now() / 1000);
    const created = await env.DB.prepare("INSERT INTO private_conversations (kind, name, owner_user_id, created_at) VALUES ('group', ?, ?, ?)").bind(name, user.id, now).run();
    const id = created.meta?.last_row_id;
    if (!id) throw new Error("group_create_failed");
    await env.DB.prepare("INSERT INTO private_conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, user.id, now).run();
    for (const m of found.results || []) {
      await env.DB.prepare("INSERT INTO private_conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(id, m.id, now).run();
    }
    return json({ success: true, conversation_id: id, message: "Your private group has been created." });
  } catch {
    return json({ success: false, message: "The private group could not be created." }, 500);
  }
}

async function privateListConversations(env, user) {
  try {
    const result = await env.DB.prepare(`
      SELECT c.id, c.kind, c.name, c.created_at,
        (SELECT m.body FROM private_messages m WHERE m.conversation_id = c.id AND m.deleted_for_everyone_at IS NULL AND NOT EXISTS (SELECT 1 FROM private_message_hidden h WHERE h.message_id = m.id AND h.user_id = ?) ORDER BY m.id DESC LIMIT 1) AS last_message,
        (SELECT m.created_at FROM private_messages m WHERE m.conversation_id = c.id AND m.deleted_for_everyone_at IS NULL AND NOT EXISTS (SELECT 1 FROM private_message_hidden h WHERE h.message_id = m.id AND h.user_id = ?) ORDER BY m.id DESC LIMIT 1) AS last_message_at,
        (SELECT u.username FROM private_conversation_members pm JOIN users u ON u.id = pm.user_id WHERE pm.conversation_id = c.id AND pm.user_id <> ? LIMIT 1) AS other_username,
        (SELECT COALESCE(u.display_name, u.username) FROM private_conversation_members pm JOIN users u ON u.id = pm.user_id WHERE pm.conversation_id = c.id AND pm.user_id <> ? LIMIT 1) AS other_name,
        (SELECT COUNT(*) FROM private_conversation_members pm WHERE pm.conversation_id = c.id) AS member_count
      FROM private_conversations c
      JOIN private_conversation_members mine ON mine.conversation_id = c.id
      WHERE mine.user_id = ?
      ORDER BY COALESCE(last_message_at, c.created_at) DESC LIMIT 100
    `).bind(user.id, user.id, user.id, user.id, user.id).all();
    return json({ success: true, conversations: result.results || [] });
  } catch {
    return json({ success: false, message: "Your private chats could not be loaded." }, 500);
  }
}

async function privateChatMessages(request, env, user, id) {
  if (!Number.isSafeInteger(id) || id < 1) return json({ success: false, message: "Invalid private conversation." }, 400);
  const member = await env.DB.prepare("SELECT 1 AS allowed FROM private_conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1").bind(id, user.id).first();
  if (!member) return json({ success: false, message: "This private conversation is not available to your account." }, 404);
  if (request.method === "GET") {
    try {
      const before = Number(new URL(request.url).searchParams.get("before") || 0);
      const result = await env.DB.prepare(`
        SELECT m.id, m.conversation_id, m.sender_user_id, m.body, m.created_at,
          pm.id AS media_id, pm.content_type AS media_content_type,
          pm.file_size AS media_file_size, pm.original_name AS media_original_name,
          u.username, COALESCE(u.display_name, u.username) AS sender_name,
          CASE WHEN m.sender_user_id = ? THEN 1 ELSE 0 END AS is_mine
        FROM private_messages m JOIN users u ON u.id = m.sender_user_id
        LEFT JOIN private_media pm ON pm.message_id = m.id
        WHERE m.conversation_id = ? AND (? = 0 OR m.id < ?)
          AND m.deleted_for_everyone_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM private_message_hidden h WHERE h.message_id = m.id AND h.user_id = ?)
        ORDER BY m.id DESC LIMIT 50
      `).bind(user.id, id, before, before, user.id).all();
      await env.DB.prepare("UPDATE private_conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?").bind(Math.floor(Date.now() / 1000), id, user.id).run();
      return json({ success: true, messages: (result.results || []).reverse() });
    } catch {
      return json({ success: false, message: "Messages could not be loaded." }, 500);
    }
  }
  const body = await readBody(request);
  const message = String(body?.body || "").trim();
  const mediaId = String(body?.media_id || "");
  if (message.length > 4000 || (!message && !mediaId)) return json({ success: false, message: "Write a message or attach a file." }, 400);
  if (mediaId && !/^[0-9a-f-]{36}$/i.test(mediaId)) return json({ success: false, message: "The attachment is invalid." }, 400);
  if (!(await checkRateLimit(request, env, "private-message:" + user.id, 60))) return json({ success: false, message: "You are sending messages too quickly. Please wait." }, 429);
  try {
    let media = null;
    if (mediaId) {
      media = await env.DB.prepare("SELECT id, content_type, file_size, original_name FROM private_media WHERE id = ? AND conversation_id = ? AND uploader_user_id = ? AND message_id IS NULL LIMIT 1").bind(mediaId, id, user.id).first();
      if (!media) return json({ success: false, message: "That attachment is unavailable or has already been shared." }, 404);
    }
    const now = Math.floor(Date.now() / 1000);
    const messageBody = message || "Shared an attachment";
    const inserted = await env.DB.prepare("INSERT INTO private_messages (conversation_id, sender_user_id, body, created_at) VALUES (?, ?, ?, ?)").bind(id, user.id, messageBody, now).run();
    const messageId = inserted.meta?.last_row_id || null;
    if (mediaId) await env.DB.prepare("UPDATE private_media SET message_id = ? WHERE id = ? AND conversation_id = ? AND uploader_user_id = ? AND message_id IS NULL").bind(messageId, mediaId, id, user.id).run();
    return json({ success: true, message: { id: messageId, conversation_id: id, sender_user_id: user.id, sender_name: user.display_name || user.username, username: user.username, body: messageBody, created_at: now, media_id: media?.id || null, media_content_type: media?.content_type || null, media_file_size: media?.file_size || null, media_original_name: media?.original_name || null } });
  } catch {
    return json({ success: false, message: "Your message could not be sent." }, 500);
  }
}

async function privateDeleteMessage(request, env, user, conversationId, messageId) {
  if (!Number.isSafeInteger(conversationId) || conversationId < 1 || !Number.isSafeInteger(messageId) || messageId < 1) return json({ success: false, message: "Invalid private message." }, 400);
  const member = await env.DB.prepare("SELECT 1 AS allowed FROM private_conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1").bind(conversationId, user.id).first();
  if (!member) return json({ success: false, message: "This private conversation is not available to your account." }, 404);
  const message = await env.DB.prepare("SELECT id, sender_user_id, created_at, deleted_for_everyone_at FROM private_messages WHERE id = ? AND conversation_id = ? LIMIT 1").bind(messageId, conversationId).first();
  if (!message) return json({ success: false, message: "This message is no longer available." }, 404);
  const body = await readBody(request), mode = String(body?.mode || ""), now = Math.floor(Date.now() / 1000);
  if (mode === "me") {
    await env.DB.prepare("INSERT OR IGNORE INTO private_message_hidden (message_id, user_id, hidden_at) VALUES (?, ?, ?)").bind(messageId, user.id, now).run();
    return json({ success: true, mode: "me", message: "Message deleted from your chat." });
  }
  if (mode === "everyone") {
    if (message.sender_user_id !== user.id) return json({ success: false, message: "You can only delete your own messages for everyone." }, 403);
    if (message.deleted_for_everyone_at) return json({ success: true, mode: "everyone", message: "This message has already been deleted for everyone." });
    await env.DB.prepare("UPDATE private_messages SET deleted_for_everyone_at = ?, deleted_for_everyone_by = ? WHERE id = ? AND conversation_id = ? AND sender_user_id = ? AND deleted_for_everyone_at IS NULL").bind(now, user.id, messageId, conversationId, user.id).run();
    return json({ success: true, mode: "everyone", message: "Message deleted for everyone." });
  }
  return json({ success: false, message: "Choose Delete for me or Delete for everyone." }, 400);
}
async function privateCreateInvite(request, env, user, id) {
  if (!(await checkRateLimit(request, env, "private-group-invite:" + user.id, 10))) return json({ success: false, message: "Please wait before creating another invitation." }, 429);
  const member = await env.DB.prepare("SELECT role FROM private_conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1").bind(id, user.id).first();
  if (!member || !["owner", "admin"].includes(member.role)) return json({ success: false, message: "Only group administrators can create invitation links." }, 403);
  const group = await env.DB.prepare("SELECT kind FROM private_conversations WHERE id = ? LIMIT 1").bind(id).first();
  if (!group || group.kind !== "group") return json({ success: false, message: "Private group not found." }, 404);
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const expires = Math.floor(Date.now() / 1000) + 604800;
  await env.DB.prepare("UPDATE private_conversations SET invite_token_hash = ?, invite_expires_at = ? WHERE id = ?").bind(await sha256(token), expires, id).run();
  return json({ success: true, invite_token: token, expires_at: expires });
}

async function privateJoinGroup(request, env, user) {
  if (!(await checkRateLimit(request, env, "private-group-join:" + user.id, 10))) return json({ success: false, message: "Please wait before using another invitation." }, 429);
  const body = await readBody(request);
  const token = String(body?.invite_token || "");
  if (!/^[a-f0-9]{40,80}$/i.test(token)) return json({ success: false, message: "This invitation link is invalid or expired." }, 400);
  const now = Math.floor(Date.now() / 1000);
  const group = await env.DB.prepare("SELECT id FROM private_conversations WHERE kind = 'group' AND invite_token_hash = ? AND invite_expires_at > ? LIMIT 1").bind(await sha256(token), now).first();
  if (!group) return json({ success: false, message: "This invitation link is invalid or expired." }, 404);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO private_conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(group.id, user.id, now).run();
    return json({ success: true, conversation_id: group.id, message: "You have joined the private group." });
  } catch {
    return json({ success: false, message: "You could not join this private group." }, 500);
  }
}



const PRIVATE_MEDIA_TYPES = {
  "image/jpeg": { kind: "image", max: 10 * 1024 * 1024, ext: "jpg" },
  "image/png": { kind: "image", max: 10 * 1024 * 1024, ext: "png" },
  "image/webp": { kind: "image", max: 10 * 1024 * 1024, ext: "webp" },
  "image/gif": { kind: "image", max: 10 * 1024 * 1024, ext: "gif" },
  "video/mp4": { kind: "video", max: 30 * 1024 * 1024, ext: "mp4" },
  "video/webm": { kind: "video", max: 30 * 1024 * 1024, ext: "webm" },
  "application/pdf": { kind: "document", max: 10 * 1024 * 1024, ext: "pdf" },
  "text/plain": { kind: "document", max: 2 * 1024 * 1024, ext: "txt" }
};

function hasFileSignature(bytes, mime) {
  const starts = (...values) => values.every((value, index) => bytes[index] === value);
  if (mime === "image/jpeg") return starts(0xff, 0xd8, 0xff);
  if (mime === "image/png") return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (mime === "image/gif") return starts(0x47, 0x49, 0x46, 0x38);
  if (mime === "image/webp") return starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (mime === "video/mp4") return bytes.length > 11 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  if (mime === "video/webm") return starts(0x1a, 0x45, 0xdf, 0xa3);
  if (mime === "application/pdf") return starts(0x25, 0x50, 0x44, 0x46, 0x2d);
  if (mime === "text/plain") {
    return bytes.length > 0 && !bytes.slice(0, Math.min(bytes.length, 512)).some(byte => byte === 0);
  }
  return false;
}

async function uploadCommunityMedia(request, env, user) {
  if (!env.MEDIA) return json({ success: false, message: "Community media storage is not configured." }, 503);
  if (!await checkRateLimit(request, env, "community-media-upload:" + user.id, 15)) return json({ success: false, message: "Too many uploads. Please wait and try again." }, 429);
  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > 32 * 1024 * 1024) return json({ success: false, message: "This upload is too large." }, 413);
  let form;
  try { form = await request.formData(); } catch { return json({ success: false, message: "Choose a valid file." }, 400); }
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return json({ success: false, message: "The upload must contain a file." }, 400);
  const rules = {
    "image/jpeg": { max: 10*1024*1024, ext: "jpg", kind: "image" },
    "image/png": { max: 10*1024*1024, ext: "png", kind: "image" },
    "image/webp": { max: 10*1024*1024, ext: "webp", kind: "image" },
    "image/gif": { max: 10*1024*1024, ext: "gif", kind: "image" },
    "video/mp4": { max: 30*1024*1024, ext: "mp4", kind: "video" },
    "video/webm": { max: 30*1024*1024, ext: "webm", kind: "video" }
  };
  const mime = String(file.type || "").toLowerCase(), rule = rules[mime];
  if (!rule) return json({ success: false, message: "Use a JPG, PNG, WebP, GIF, MP4 or WebM file." }, 415);
  if (file.size < 1 || file.size > rule.max) return json({ success: false, message: rule.kind === "video" ? "Videos are limited to 30 MB." : "Images are limited to 10 MB." }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasFileSignature(bytes, mime)) return json({ success: false, message: "The file contents do not match its file type." }, 415);
  const id = crypto.randomUUID(), key = "community/" + user.id + "/" + id + "." + rule.ext;
  const name = String(file.name || "community-upload").replace(/[\/\\\x00-\x1f\x7f]/g, "_").slice(0,120);
  try {
    await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mime, cacheControl: "private, no-store" } });
    try {
      await env.DB.prepare("INSERT INTO community_media (id, owner_user_id, object_key, content_type, file_size, original_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(id, user.id, key, mime, file.size, name, Math.floor(Date.now()/1000)).run();
    } catch (error) { await env.MEDIA.delete(key); throw error; }
    return json({ success: true, media: { id, type: rule.kind, content_type: mime, name, size: file.size } }, 201);
  } catch { return json({ success: false, message: "The file could not be saved." }, 500); }
}

async function readCommunityMedia(request, env, url, mediaId) {
  if (!env.MEDIA || !/^[0-9a-f-]{36}$/i.test(mediaId)) return json({ success: false, message: "Media not found." }, 404);
  const token = request.headers.get("Authorization");
  const viewer = token ? await getSessionUser(request, env) : null;
  if (token && !viewer) return json({ success: false, message: "Please sign in again." }, 401);
  try {
    const media = await env.DB.prepare("SELECT object_key, content_type, original_name FROM community_media WHERE id = ?").bind(mediaId).first();
    if (!media) return json({ success: false, message: "Media not found." }, 404);
    const post = await env.DB.prepare("SELECT id FROM community_posts WHERE media_id = ? AND status = 'visible' LIMIT 1").bind(mediaId).first();
    const postComment = await env.DB.prepare("SELECT post_id FROM community_post_comments WHERE media_id = ? AND status = 'visible' LIMIT 1").bind(mediaId).first();
    const publicComment = await env.DB.prepare("SELECT id FROM community_comments WHERE media_id = ? AND status = 'visible' LIMIT 1").bind(mediaId).first();
    let allowed = Boolean(publicComment);
    if (post) allowed = await canViewCommunityPost(env, post.id, viewer?.id);
    if (postComment) allowed = await canViewCommunityPost(env, postComment.post_id, viewer?.id);
    if (!allowed) return json({ success: false, message: "Media not found." }, 404);
    const object = await env.MEDIA.get(media.object_key);
    if (!object) return json({ success: false, message: "Media not found." }, 404);
    const headers = new Headers(corsHeaders());
    headers.set("Content-Type", media.content_type);
    headers.set("Content-Length", String(object.size));
    headers.set("Content-Disposition", "inline");
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(object.body, { status: 200, headers });
  } catch { return json({ success: false, message: "Media could not be retrieved." }, 500); }
}

async function uploadPrivateChatMedia(request, env, user, conversationId) {
  if (!env.MEDIA) return json({ success: false, message: "Private media storage is not configured." }, 503);
  if (!Number.isSafeInteger(conversationId) || conversationId < 1) return json({ success: false, message: "Invalid conversation." }, 400);
  const member = await env.DB.prepare(
    "SELECT 1 AS allowed FROM private_conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1"
  ).bind(conversationId, user.id).first();
  if (!member) return json({ success: false, message: "This private conversation is not available to your account." }, 404);
  if (!(await checkRateLimit(request, env, "private-media-upload:" + user.id, 20))) {
    return json({ success: false, message: "Too many uploads. Please wait before trying again." }, 429);
  }

  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > 32 * 1024 * 1024) return json({ success: false, message: "This upload is too large." }, 413);

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ success: false, message: "Choose a valid file to upload." }, 400);
  }
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function" || typeof file.type !== "string") {
    return json({ success: false, message: "The upload must contain a file." }, 400);
  }
  const mime = file.type.toLowerCase();
  const rule = PRIVATE_MEDIA_TYPES[mime];
  if (!rule) return json({ success: false, message: "This file type is not supported." }, 415);
  if (file.size < 1 || file.size > rule.max) {
    return json({ success: false, message: "This file exceeds the size limit for its type." }, 413);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasFileSignature(bytes, mime)) {
    return json({ success: false, message: "The file contents do not match its declared file type." }, 415);
  }

  const id = crypto.randomUUID();
  const objectKey = "private-chat/" + conversationId + "/" + id + "." + rule.ext;
  const now = Math.floor(Date.now() / 1000);
  const suppliedName = String(file.name || "attachment").replace(/[\/\\\x00-\x1f\x7f]/g, "_").slice(0, 120) || "attachment";

  try {
    await env.MEDIA.put(objectKey, bytes, {
      httpMetadata: {
        contentType: mime,
        cacheControl: "private, no-store"
      }
    });
    try {
      await env.DB.prepare(`
        INSERT INTO private_media
          (id, conversation_id, uploader_user_id, object_key, content_type, file_size, original_name, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, conversationId, user.id, objectKey, mime, file.size, suppliedName, now).run();
    } catch (error) {
      await env.MEDIA.delete(objectKey);
      throw error;
    }
    return json({
      success: true,
      media: {
        id,
        conversation_id: conversationId,
        type: rule.kind,
        content_type: mime,
        size: file.size,
        name: suppliedName,
        url: "/api/private/media/" + id,
        created_at: now
      }
    }, 201);
  } catch {
    return json({ success: false, message: "The file could not be saved. Please try again." }, 500);
  }
}

async function readPrivateChatMedia(request, env, user, mediaId) {
  if (!env.MEDIA) return json({ success: false, message: "Private media storage is not configured." }, 503);
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) return json({ success: false, message: "Media not found." }, 404);
  try {
    const media = await env.DB.prepare(`
      SELECT pm.object_key, pm.content_type, pm.original_name
      FROM private_media pm
      JOIN private_conversation_members cm ON cm.conversation_id = pm.conversation_id
      WHERE pm.id = ? AND cm.user_id = ?
      LIMIT 1
    `).bind(mediaId, user.id).first();
    if (!media) return json({ success: false, message: "Media not found." }, 404);
    const object = await env.MEDIA.get(media.object_key);
    if (!object) return json({ success: false, message: "Media not found." }, 404);

    const safeName = String(media.original_name || "attachment").replace(/["\\\r\n]/g, "_");
    const inline = media.content_type.startsWith("image/") || media.content_type.startsWith("video/");
    const headers = new Headers(corsHeaders());
    headers.set("Content-Type", media.content_type);
    headers.set("Content-Length", String(object.size));
    headers.set("Content-Disposition", (inline ? "inline" : "attachment") + '; filename="' + safeName + '"');
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(object.body, { status: 200, headers });
  } catch {
    return json({ success: false, message: "Media could not be retrieved." }, 500);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }

    if (!env.DB) {
      return json({
        success: false,
        message: "Database connection is unavailable."
      }, 503);
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();

        return json({
          success: true,
          message: "AcumenFx authentication API is connected to D1."
        });
      } catch {
        return json({
          success: false,
          message: "Database connection failed."
        }, 500);
      }
    }

    if (path === "/api/register" && request.method === "POST") {
      return register(request, env);
    }

    if (path === "/api/verify" && request.method === "POST") {
      return verifyEmail(request, env);
    }

    if (path === "/api/resend-verification" && request.method === "POST") {
      return resendVerification(request, env);
    }

    if (path === "/api/login" && request.method === "POST") {
      return login(request, env);
    }

    if ((path === "/api/me" || path === "/api/profile") && request.method === "GET") {
      return profile(request, env);
    }

    if (path === "/api/library" && ["GET", "POST"].includes(request.method)) {
      return library(request, env);
    }

    if (path === "/api/me/display-name" && request.method === "POST") {
      return updateDisplayName(request, env);
    }

    if (path === "/api/me/bio" && request.method === "POST") {
      return updateBio(request, env);
    }

    if (path === "/api/me/profile" && request.method === "POST") {
      return updateMemberProfile(request, env);
    }

    if (path === "/api/community/members" && request.method === "GET") {
      const token = request.headers.get("Authorization");
      let viewer = null;
      if (token) {
        viewer = await getSessionUser(request, env);
        if (!viewer) return json({ success: false, message: "Please sign in again." }, 401);
      }
      return communityMemberProfile(request, env, url, viewer);
    }

    if (path === "/api/community/friends" && ["GET", "POST"].includes(request.method)) {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return communityFriends(request, env, auth.user);
    }

    if (path === "/api/me/profile-picture" && request.method === "POST") {
      return updateProfilePicture(request, env);
    }

    if (path === "/api/me/profile-picture" && request.method === "DELETE") {
      return removeProfilePicture(request, env);
    }

    if (path === "/api/me/sessions" && request.method === "GET") {
      return listSessions(request, env);
    }

    if (path === "/api/me/sessions/logout-other" &&
        request.method === "POST") {
      return logoutOtherDevices(request, env);
    }

    if (path === "/api/logout-all" && request.method === "POST") {
      return logoutAllDevices(request, env);
    }

    if (path === "/api/me" && request.method === "DELETE") {
      return deleteAccount(request, env);
    }

    if (path === "/api/me/username" && request.method === "POST") {
      return updateUsername(request, env);
    }

    if (path === "/api/me/email" && request.method === "POST") {
      return updateEmail(request, env);
    }

    if (path === "/api/me/password" && request.method === "POST") {
      return updatePassword(request, env);
    }


    if (path === "/api/private/members" && request.method === "GET") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateMemberSearch(env, url, auth.user);
    }
    if (path === "/api/private/chats" && request.method === "GET") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateListConversations(env, auth.user);
    }
    if (path === "/api/private/chats" && request.method === "POST") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateCreateDirect(request, env, auth.user);
    }
    if (path === "/api/private/groups" && request.method === "POST") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateCreateGroup(request, env, auth.user);
    }
    if (path === "/api/private/groups/join" && request.method === "POST") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateJoinGroup(request, env, auth.user);
    }
    const privateMediaUploadMatch = path.match(/^\/api\/private\/chats\/(\d+)\/media$/);
    if (privateMediaUploadMatch && request.method === "POST") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return uploadPrivateChatMedia(request, env, auth.user, Number(privateMediaUploadMatch[1]));
    }
    const privateMediaReadMatch = path.match(/^\/api\/private\/media\/([0-9a-f-]{36})$/i);
    if (privateMediaReadMatch && request.method === "GET") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return readPrivateChatMedia(request, env, auth.user, privateMediaReadMatch[1]);
    }
    if (path === "/api/community/media" && request.method === "POST") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return uploadCommunityMedia(request, env, auth.user);
    }
    const communityMediaMatch = path.match(/^\/api\/community\/media\/([0-9a-f-]{36})$/i);
    if (communityMediaMatch && request.method === "GET") {
      return readCommunityMedia(request, env, url, communityMediaMatch[1]);
    }
    const privateDeleteMatch = path.match(/^\/api\/private\/chats\/(\d+)\/messages\/(\d+)$/);
    if (privateDeleteMatch && request.method === "DELETE") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateDeleteMessage(request, env, auth.user, Number(privateDeleteMatch[1]), Number(privateDeleteMatch[2]));
    }
    const privateMessagesMatch = path.match(/^\/api\/private\/chats\/(\d+)\/messages$/);
    if (privateMessagesMatch && ["GET", "POST"].includes(request.method)) {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateChatMessages(request, env, auth.user, Number(privateMessagesMatch[1]));
    }
    const privateInviteMatch = path.match(/^\/api\/private\/groups\/(\d+)\/invite$/);
    if (privateInviteMatch && request.method === "POST") {
      const auth = await requirePrivateMember(request, env);
      if (auth.response) return auth.response;
      return privateCreateInvite(request, env, auth.user, Number(privateInviteMatch[1]));
    }

    if (path === "/api/community/posts" && ["GET", "POST"].includes(request.method)) {
      return communityPosts(request, env, url);
    }

    if (path === "/api/community/posts/report" && request.method === "POST") {
      return reportCommunityPost(request, env);
    }

    if (path === "/api/community/comments" && ["GET", "POST"].includes(request.method)) {
      return communityComments(request, env, url);
    }

    if (path === "/api/community/comments/report" && request.method === "POST") {
      return reportCommunityComment(request, env);
    }

    if (path === "/api/logout" && request.method === "POST") {
      return logout(request, env);
    }

    if (path === "/api/forgot" && request.method === "POST") {
      return forgotPassword(request, env);
    }

    if (path === "/api/reset" && request.method === "POST") {
      return resetPassword(request, env);
    }

    return json({
      success: false,
      message: "Endpoint not found."
    }, 404);
  }
};
