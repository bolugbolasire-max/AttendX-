// super-admin-login.js
import { auth, db } from "./firebase-config.js";
import {
  signInWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  doc,
  getDoc
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {
  checkLoginAllowed,
  recordFailedAttempt,
  clearLoginAttempts,
  RATE_LIMIT_CONFIG
} from "./login-rate-limit.js";

const loginForm = document.getElementById("loginForm");
const loginBtn = document.getElementById("loginBtn");
const formMessage = document.getElementById("formMessage");

function showMessage(text, type) {
  formMessage.textContent = text;
  formMessage.className = `form-message ${type}`;
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();

  // Require the reCAPTCHA checkbox to be completed before attempting
  // sign-in. This is a frontend-only check (no server-side secret-key
  // verification, since AttendX has no backend) — it stops casual bots
  // and scripted submissions, but isn't a guarantee against a
  // determined attacker inspecting the client code.
  const recaptchaResponse = grecaptcha.getResponse();
  if (!recaptchaResponse) {
    showMessage("Please complete the reCAPTCHA before logging in.", "error");
    return;
  }

  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;

  showMessage("", "");

  // Rate limit check happens BEFORE calling Firebase Auth at all —
  // checking after would mean an already-blocked attacker still gets
  // to try their password against Firebase, which defeats the point.
  const rateLimitStatus = await checkLoginAllowed(email);
  if (rateLimitStatus.blocked) {
    showMessage(
      `Too many failed attempts. Please try again in ${rateLimitStatus.minutesRemaining} minute${rateLimitStatus.minutesRemaining === 1 ? "" : "s"}.`,
      "error"
    );
    grecaptcha.reset();
    return;
  }

  loginBtn.disabled = true;
  loginBtn.textContent = "Logging in...";

  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;

    const userDocRef = doc(db, "users", user.uid);
    const userDocSnap = await getDoc(userDocRef);

    if (!userDocSnap.exists()) {
      showMessage("No profile found for this account.", "error");
      grecaptcha.reset();
      loginBtn.disabled = false;
      loginBtn.textContent = "Login";
      return;
    }

    const userData = userDocSnap.data();

    if (userData.role !== "superadmin") {
      showMessage("This account is not authorized as Super Admin.", "error");
      grecaptcha.reset();
      loginBtn.disabled = false;
      loginBtn.textContent = "Login";
      return;
    }

    // Successful, authorized login — clear any past failed-attempt
    // history for this email so it starts fresh next time.
    await clearLoginAttempts(email);

    showMessage("Login successful. Redirecting...", "success");

    setTimeout(() => {
      window.location.href = "super-admin-dashboard.html";
    }, 1200);

  } catch (error) {
    console.error(error);

    // Any Firebase Auth failure counts toward the lockout — wrong
    // password, unknown user, anything. Recording it here (rather
    // than only for "wrong password" specifically) means an attacker
    // can't dodge the limiter just by triggering a different error
    // code.
    const newCount = await recordFailedAttempt(email);
    const attemptsLeft = newCount !== null ? Math.max(0, RATE_LIMIT_CONFIG.MAX_ATTEMPTS - newCount) : null;

    if (error.code === "auth/invalid-credential" || error.code === "auth/wrong-password") {
      if (attemptsLeft !== null && attemptsLeft > 0 && attemptsLeft <= 2) {
        showMessage(`Incorrect email or password. ${attemptsLeft} attempt${attemptsLeft === 1 ? "" : "s"} remaining before a temporary lockout.`, "error");
      } else if (attemptsLeft === 0) {
        showMessage(`Too many failed attempts. Please try again in ${RATE_LIMIT_CONFIG.LOCKOUT_MINUTES} minutes.`, "error");
      } else {
        showMessage("Incorrect email or password.", "error");
      }
    } else if (error.code === "auth/user-not-found") {
      showMessage("No account found with this email.", "error");
    } else if (error.code === "auth/invalid-email") {
      showMessage("Please enter a valid email address.", "error");
    } else if (error.code === "auth/too-many-requests") {
      showMessage("Too many attempts. Please try again later.", "error");
    } else {
      showMessage("Something went wrong. Please try again.", "error");
    }

    grecaptcha.reset();
    loginBtn.disabled = false;
    loginBtn.textContent = "Login";
  }
});