// login-rate-limit.js
//
// Shared login rate limiting for all four AttendX login pages
// (student, lecturer, school admin, super admin). After 5 failed
// attempts for the same email, further attempts are blocked for 10
// minutes — regardless of which portal they're trying, since the
// same email attempting multiple portals is itself worth blocking.
//
// Tracked in Firestore, keyed by a hash-free lowercased email, so it
// works BEFORE the person is signed in (rate limiting has to happen
// pre-auth, or it's trivial to bypass). See firestore.rules for the
// matching security rule that allows signed-out writes to this
// specific collection only.

import { db } from "./firebase-config.js";
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
  increment
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const MAX_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 10;
const LOCKOUT_MS = LOCKOUT_MINUTES * 60 * 1000;

// Firestore document IDs can't contain "/" or a few other characters,
// so a raw email needs a small amount of encoding to be safely used
// as a doc ID. This is reversible-ish but we never need to reverse
// it — the email is also stored as a plain field inside the doc for
// any future debugging/display needs.
function emailToDocId(email) {
  return email.trim().toLowerCase().replace(/[^a-z0-9@._-]/g, "_");
}

/**
 * Call this BEFORE attempting sign-in. Returns either:
 *   { blocked: false }
 *   { blocked: true, minutesRemaining: <number> }
 */
export async function checkLoginAllowed(email) {
  const docId = emailToDocId(email);
  const attemptDocRef = doc(db, "loginAttempts", docId);

  try {
    const snap = await getDoc(attemptDocRef);
    if (!snap.exists()) {
      return { blocked: false };
    }

    const data = snap.data();

    if (data.lockedUntil && data.lockedUntil.toMillis) {
      const lockedUntilMs = data.lockedUntil.toMillis();
      const now = Date.now();

      if (now < lockedUntilMs) {
        const minutesRemaining = Math.ceil((lockedUntilMs - now) / 60000);
        return { blocked: true, minutesRemaining };
      }

      // Lock has expired — clean up so the next successful check
      // starts fresh, rather than leaving a stale doc around forever.
      await deleteDoc(attemptDocRef).catch(() => {});
      return { blocked: false };
    }

    return { blocked: false };

  } catch (error) {
    // If we can't reach Firestore to check, fail OPEN rather than
    // locking every user out due to a network hiccup — availability
    // of the login page matters more than a rare missed rate-limit
    // check. The real Firebase Auth error handling downstream still
    // applies normal password checking regardless.
    console.error("Rate limit check failed, allowing login attempt:", error);
    return { blocked: false };
  }
}

/**
 * Call this after a FAILED login attempt (wrong password, user not
 * found, etc — any Firebase Auth error). Increments the attempt
 * counter and locks the email out once it hits MAX_ATTEMPTS.
 */
export async function recordFailedAttempt(email) {
  const docId = emailToDocId(email);
  const attemptDocRef = doc(db, "loginAttempts", docId);

  try {
    const snap = await getDoc(attemptDocRef);
    const currentCount = snap.exists() ? (snap.data().attemptCount || 0) : 0;
    const newCount = currentCount + 1;

    if (newCount >= MAX_ATTEMPTS) {
      await setDoc(attemptDocRef, {
        email: email.trim().toLowerCase(),
        attemptCount: newCount,
        lockedUntil: new Date(Date.now() + LOCKOUT_MS),
        updatedAt: serverTimestamp()
      });
    } else {
      await setDoc(attemptDocRef, {
        email: email.trim().toLowerCase(),
        attemptCount: newCount,
        updatedAt: serverTimestamp()
      });
    }

    return newCount;

  } catch (error) {
    console.error("Could not record failed login attempt:", error);
    return null;
  }
}

/**
 * Call this after a SUCCESSFUL login, to clear any attempt history
 * for that email so a genuine future mistake starts counting from
 * zero rather than carrying over old failures.
 */
export async function clearLoginAttempts(email) {
  const docId = emailToDocId(email);
  const attemptDocRef = doc(db, "loginAttempts", docId);
  try {
    await deleteDoc(attemptDocRef);
  } catch (error) {
    // Non-critical — if this fails, the worst case is the counter
    // isn't reset, not that anything breaks for the user.
    console.error("Could not clear login attempts:", error);
  }
}

export const RATE_LIMIT_CONFIG = { MAX_ATTEMPTS, LOCKOUT_MINUTES };