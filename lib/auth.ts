import { randomBytes, createHash, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextRequest } from "next/server";

/**
 * Accounts: email and password, with server-side sessions in an HTTP-only cookie.
 *
 * - Passwords: scrypt with a random salt. The stored value records its parameters.
 * - Sessions: a random 256-bit token is sent to the browser. Only its SHA-256 hash
 *   is stored, so a database read does not reveal a working session.
 * - Cookie: HttpOnly, SameSite=Strict (blocks cross-site requests), Secure in
 *   production, expires after SESSION_DAYS.
 */

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number }
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const SESSION_COOKIE = "sw_session";
export const SESSION_DAYS = 7;
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  // Wallet-only accounts have no password; comparing against nothing must fail, not crash.
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmail(email: string): string | null {
  if (email.length > 254 || !EMAIL.test(email)) return "Enter a valid email address.";
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < MIN_PASSWORD) return `The password must be at least ${MIN_PASSWORD} characters.`;
  if (password.length > MAX_PASSWORD) return `The password must be at most ${MAX_PASSWORD} characters.`;
  return null;
}

/**
 * Secure is on in production so the cookie is sent only over HTTPS. Set
 * COOKIE_SECURE=false only for local testing over plain HTTP.
 */
function secureFlag(): string {
  const on = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE !== "false" : process.env.NODE_ENV === "production";
  return on ? "; Secure" : "";
}

export function sessionCookie(token: string): string {
  const secure = secureFlag();
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = secureFlag();
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
}

export function readSessionToken(req: NextRequest): string | null {
  return req.cookies.get(SESSION_COOKIE)?.value ?? null;
}

/** The signed-in user for this request, or null. Null also when the database is not configured. */
export async function currentUser(req: NextRequest): Promise<{ id: string; email: string | null } | null> {
  const token = readSessionToken(req);
  if (!token) return null;
  const { isSupabaseConfigured, userForSessionHash } = await import("./supabase");
  if (!isSupabaseConfigured()) return null;
  return userForSessionHash(hashSessionToken(token));
}
