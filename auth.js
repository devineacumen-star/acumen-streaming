const AUTH_API = "https://acumenfx-streaming-auth.devineacumen.workers.dev";

function accountMessage(form, message, success = false) {
  let output = form.querySelector(".account-message");

  if (!output) {
    output = document.createElement("p");
    output.className = "account-message";
    output.setAttribute("role", "status");
    form.appendChild(output);
  }

  output.textContent = message;
  output.style.color = success ? "#58d68d" : "#ff8b80";
}

function emailVerificationRequired(error) {
  const message = String(error?.message || "").toLowerCase();
  return /email.*verif|verif.*email/.test(message);
}

async function accountRequest(path, data = null, token = null, method = null) {
  const options = {
    method: method || (data === null ? "GET" : "POST"),
    headers: {}
  };

  if (data !== null) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }

  if (token) {
    options.headers["Authorization"] = "Bearer " + token;
  }

  const response = await fetch(AUTH_API + path, options);
  const result = await response.json().catch(() => ({}));

  if (!response.ok || !result.success) {
    const error = new Error(result.message || "Something went wrong.");
    error.status = response.status;
    throw error;
  }

  return result;
}

// Registration
document.getElementById("signup-form")?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');

  button.disabled = true;
  button.textContent = "Creating account...";

  try {
    const result = await accountRequest("/api/register", {
      username: form.elements.username.value,
      email: form.elements.email.value,
      password: form.elements.password.value
    });

    document.getElementById("verify-email").value =
      form.elements.email.value.trim();

    accountMessage(
      document.getElementById("verify-form"),
      `${result.message} Please check your email for a verification code.`,
      true
    );
    form.reset();
    openAccountPage("verify");
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Create Account";
  }
});

// Email verification
document.getElementById("verify-form")?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');

  button.disabled = true;
  button.textContent = "Verifying...";

  try {
    const result = await accountRequest("/api/verify", {
      email: document.getElementById("verify-email").value.trim(),
      code: document.getElementById("verify-code").value.trim()
    });

    accountMessage(
      form,
      `${result.message} Your email is now verified. You can return to sign in.`,
      true
    );
    form.reset();
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Verify Email";
  }
});

// Resend verification code
document.getElementById("resend-code")?.addEventListener("click", async () => {
  const form = document.getElementById("verify-form");
  const button = document.getElementById("resend-code");

  button.disabled = true;
  button.textContent = "Requesting...";

  try {
    const result = await accountRequest("/api/resend-verification", {
      email: document.getElementById("verify-email").value.trim()
    });

    accountMessage(form, result.message, true);
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Request Fresh Code";
  }
});

document.getElementById("verification-back-to-signin")?.addEventListener(
  "click",
  () => openAccountPage("signin")
);

// Sign in
document.getElementById("signin-form")?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');

  button.disabled = true;
  button.textContent = "Signing in...";

  try {
    const result = await accountRequest("/api/login", {
      identity: document.getElementById("signin-identity").value,
      password: document.getElementById("signin-password").value
    });

    localStorage.setItem("acumenfx_session", result.token);

    form.reset();
    await loadAccountProfile();
    activateNav("home");
    goHome();
  } catch (error) {
    if (emailVerificationRequired(error)) {
      const identity = document.getElementById("signin-identity").value.trim();
      const verifyEmail = document.getElementById("verify-email");
      verifyEmail.value = identity.includes("@") ? identity : "";

      accountMessage(
        document.getElementById("verify-form"),
        "Your email address is not verified. Enter your registered email and request a fresh verification code.",
        false
      );
      openAccountPage("verify");
    } else {
      accountMessage(form, error.message);
    }
  } finally {
    button.disabled = false;
    button.textContent = "Sign In";
  }
});

// Forgot password navigation
document.getElementById("forgot-password-link")?.addEventListener("click", () => {
  openAccountPage("forgot");
});

// Request password reset code
document.getElementById("forgot-form")?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');

  button.disabled = true;
  button.textContent = "Sending...";

  try {
    const email = document.getElementById("forgot-email").value;

    const result = await accountRequest("/api/forgot", { email });

    document.getElementById("reset-email").value = email;
    accountMessage(form, result.message, true);
    openAccountPage("reset");
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Send Reset Code";
  }
});

// Reset password
document.getElementById("reset-form")?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');

  button.disabled = true;
  button.textContent = "Resetting...";

  try {
    const result = await accountRequest("/api/reset", {
      email: document.getElementById("reset-email").value,
      code: document.getElementById("reset-code").value,
      password: document.getElementById("new-password").value
    });

    localStorage.removeItem("acumenfx_session");
    accountMessage(form, result.message, true);
    form.reset();
    openAccountPage("signin");
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Reset Password";
  }
});

function profilePictureKey(username) {
  return `acumenfx_profile_picture:${username.toLowerCase()}`;
}

function renderProfileAvatar(displayName, username, profilePicture) {
  const avatar = document.querySelector(".profile-avatar");
  const storedPicture = profilePicture ||
    localStorage.getItem(profilePictureKey(username));
  avatar.replaceChildren();

  if (storedPicture) {
    const image = document.createElement("img");
    image.src = storedPicture;
    image.alt = `${displayName} profile picture`;
    image.onerror = () => {
      localStorage.removeItem(profilePictureKey(username));
      renderProfileAvatar(displayName, username);
    };
    avatar.append(image);
    return;
  }

  avatar.textContent = displayName.charAt(0).toUpperCase();
}

function renderAccountProfile(user) {
  const displayName = user.display_name || user.username;
  const hour = new Date().getHours();
  const greeting = hour < 12
    ? "Good morning"
    : hour < 18 ? "Good afternoon" : "Good evening";

  document.getElementById("profile-username").textContent = displayName;
  document.getElementById("profile-registered-username").textContent =
    `Username: ${user.username}`;
  document.getElementById("profile-email").textContent = user.email;
  document.getElementById("member-home-name").textContent = displayName;
  document.getElementById("member-home-greeting").textContent = greeting;
  document.getElementById("profile-status").textContent =
    user.email_verified ? "Verified" : "Not verified";

  document.getElementById("profile-joined").textContent =
    new Date(user.created_at * 1000).toLocaleDateString();

  renderProfileAvatar(displayName, user.username, user.profile_picture);
  document.getElementById("profile-display-name").value =
    user.display_name || "";
}

function clearAccountLibrary() {
  saved = new Map();
  historyList = [];
  updateCounts();
  refreshSavedCards();
}

async function loadAccountLibrary() {
  const token = localStorage.getItem("acumenfx_session");
  if (!token) {
    clearAccountLibrary();
    return;
  }

  const result = await accountRequest("/api/library", null, token);
  saved = readSaved(result.library?.watchlist);
  historyList = readHistory(result.library?.history);
  updateCounts();
  refreshSavedCards();
}

function updateAccountNavigation(isSignedIn) {
  ["signin", "signup"].forEach(name => {
    const button = document.querySelector(`[data-nav="${name}"]`);
    if (button) button.hidden = isSignedIn;
  });
}

// Load personal profile
async function loadAccountProfile() {
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    updateAccountNavigation(false);
    openAccountPage("signin");
    return;
  }

  let result;
  try {
    result = await accountRequest("/api/me", null, token);
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem("acumenfx_session");
      updateAccountNavigation(false);
      openAccountPage("signin");
    }
    throw error;
  }

  renderAccountProfile(result.user);
  updateAccountNavigation(true);

  try {
    await loadAccountLibrary();
  } catch (error) {
    console.warn("Saved library could not be loaded:", error);
    $("#status").textContent =
      "Signed in, but your saved library could not be loaded.";
  }
}

async function openProfilePage() {
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    openAccountPage("signin");
    return;
  }

  openAccountPage("profile");

  try {
    await loadAccountProfile();
  } catch {
    return;
  }
}

// Sign out
document.getElementById("logout-button")?.addEventListener("click", async () => {
  const token = localStorage.getItem("acumenfx_session");

  try {
    if (token) {
      await accountRequest("/api/logout", {}, token);
    }
  } catch (error) {
    console.error("Sign-out request failed:", error);
  } finally {
    localStorage.removeItem("acumenfx_session");
    clearAccountLibrary();
    updateAccountNavigation(false);
    stopPlayer();
    closeFootballPlayer();
    openAccountPage("signin");
  }
});

const editProfileButton = document.getElementById("edit-profile");
const profileEditMenu = document.getElementById("profile-edit-menu");
const editProfileForm = document.getElementById("edit-profile-form");
const editProfilePictureForm =
  document.getElementById("edit-profile-picture-form");
const editUsernameForm = document.getElementById("edit-username-form");
const editEmailForm = document.getElementById("edit-email-form");
const editPasswordForm = document.getElementById("edit-password-form");
const deleteAccountForm = document.getElementById("delete-account-form");

editProfilePictureForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const file = form.elements.profile_picture.files[0];
  const username = document
    .getElementById("profile-registered-username")
    .textContent
    .replace("Username: ", "")
    .trim();

  if (!file) {
    accountMessage(form, "Choose a profile picture first.");
    return;
  }

  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    accountMessage(form, "Use a JPG, PNG or WebP image.");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    accountMessage(form, "Choose an image smaller than 5 MB.");
    return;
  }

  button.disabled = true;
  button.textContent = "Saving...";

  try {
    const picture = await resizeProfilePicture(file);
    const token = localStorage.getItem("acumenfx_session");

    if (!token) {
      accountMessage(form, "Your session has expired. Please sign in again.");
      openAccountPage("signin");
      return;
    }

    const result = await accountRequest("/api/me/profile-picture", {
      profile_picture: picture
    }, token);
    localStorage.setItem(profilePictureKey(username), picture);
    renderProfileAvatar(
      document.getElementById("profile-username").textContent,
      username,
      result.user.profile_picture
    );
    accountMessage(form, result.message, true);
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Save Profile Picture";
  }
});

document.getElementById("remove-profile-picture")?.addEventListener(
  "click",
  async () => {
    const token = localStorage.getItem("acumenfx_session");
    if (!token) {
      openAccountPage("signin");
      return;
    }

    const username = document
      .getElementById("profile-registered-username")
      .textContent
      .replace("Username: ", "")
      .trim();

    try {
      const result = await accountRequest("/api/me/profile-picture", {
        profile_picture: null
      }, token);
      localStorage.removeItem(profilePictureKey(username));
      renderAccountProfile(result.user);
      accountMessage(profileEditMenu, result.message, true);
    } catch (error) {
      accountMessage(profileEditMenu, error.message);
    }
  }
);

function resizeProfilePicture(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Choose a valid image file."));
      image.onload = () => {
        const size = Math.min(image.width, image.height);
        const startX = (image.width - size) / 2;
        const startY = (image.height - size) / 2;
        const canvas = document.createElement("canvas");
        canvas.width = 512;
        canvas.height = 512;
        const context = canvas.getContext("2d");

        if (!context) {
          reject(new Error("Your browser cannot process that image."));
          return;
        }

        context.drawImage(
          image,
          startX,
          startY,
          size,
          size,
          0,
          0,
          512,
          512
        );

        const dataUrl = canvas.toDataURL("image/webp", 0.84);
        if (!dataUrl.startsWith("data:image/")) {
          reject(new Error("Your browser cannot save that image."));
          return;
        }
        resolve(dataUrl);
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

editProfileButton?.addEventListener("click", () => {
  profileEditMenu.hidden = false;
  editProfileButton.hidden = true;
});

document.getElementById("profile-edit-close")?.addEventListener("click", () => {
  profileEditMenu.hidden = true;
  editProfileButton.hidden = false;
});

function openProfileEditForm(form, focusSelector) {
  profileEditMenu.hidden = true;
  form.hidden = false;
  form.querySelector(focusSelector)?.focus();
}

document.getElementById("edit-display-name")?.addEventListener("click", () => {
  openProfileEditForm(editProfileForm, "#profile-display-name");
});

document.getElementById("edit-profile-picture")?.addEventListener("click", () => {
  openProfileEditForm(editProfilePictureForm, "#profile-picture");
});

document.getElementById("edit-username")?.addEventListener("click", () => {
  openProfileEditForm(editUsernameForm, "#profile-new-username");
});

document.getElementById("edit-email")?.addEventListener("click", () => {
  openProfileEditForm(editEmailForm, "#profile-new-email");
});

document.getElementById("edit-password")?.addEventListener("click", () => {
  openProfileEditForm(editPasswordForm, "#profile-current-password");
});

document.getElementById("show-sessions")?.addEventListener("click", async () => {
  const token = localStorage.getItem("acumenfx_session");
  const list = document.getElementById("session-list");
  const status = document.getElementById("session-list-status");
  const items = document.getElementById("session-list-items");
  profileEditMenu.hidden = true;
  list.hidden = false;
  status.textContent = "Loading sessions...";
  items.replaceChildren();

  try {
    const result = await accountRequest("/api/sessions", null, token);
    status.textContent = `${result.sessions.length} active sign-in session(s).`;
    result.sessions.forEach(session => {
      const item = document.createElement("li");
      item.textContent =
        `${session.current ? "Current device" : "Other device"} · ` +
        `Signed in ${new Date(session.created_at * 1000).toLocaleString()}`;
      items.append(item);
    });
  } catch (error) {
    status.textContent = error.message;
  }
});

document.getElementById("session-list-close")?.addEventListener("click", () => {
  document.getElementById("session-list").hidden = true;
  profileEditMenu.hidden = false;
});

document.getElementById("logout-all-button")?.addEventListener(
  "click",
  async () => {
    const token = localStorage.getItem("acumenfx_session");
    if (!token) return;

    try {
      const result = await accountRequest("/api/logout-all", {}, token);
      localStorage.removeItem("acumenfx_session");
      clearAccountLibrary();
      updateAccountNavigation(false);
      openAccountPage("signin");
      accountMessage(document.getElementById("signin-form"), result.message, true);
    } catch (error) {
      accountMessage(profileEditMenu, error.message);
    }
  }
);

document.getElementById("delete-account-button")?.addEventListener(
  "click",
  () => {
    openProfileEditForm(deleteAccountForm, "#delete-account-password");
  }
);

deleteAccountForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const token = localStorage.getItem("acumenfx_session");

  if (!token || !window.confirm(
    "Permanently delete your account and all saved data?"
  )) return;

  button.disabled = true;
  button.textContent = "Deleting...";

  try {
    const result = await accountRequest("/api/me", {
      current_password: form.elements.current_password.value
    }, token, "DELETE");
    localStorage.removeItem("acumenfx_session");
    clearAccountLibrary();
    updateAccountNavigation(false);
    openAccountPage("signin");
    accountMessage(document.getElementById("signin-form"), result.message, true);
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Permanently Delete Account";
  }
});

document.querySelectorAll("[data-profile-form-cancel]").forEach(button => {
  button.addEventListener("click", () => {
    const form = button.closest("form");
    form.hidden = true;
    form.querySelector(".account-message")?.remove();
    profileEditMenu.hidden = false;
  });
});

document.getElementById("profile-forgot-password")?.addEventListener(
  "click",
  () => {
    document.getElementById("forgot-email").value =
      document.getElementById("profile-email").textContent;
    openAccountPage("forgot");
  }
);

editProfileForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    accountMessage(form, "Your session has expired. Please sign in again.");
    openAccountPage("signin");
    return;
  }

  button.disabled = true;
  button.textContent = "Saving...";

  try {
    const displayName = form.elements.display_name.value.trim();
    const result = await accountRequest("/api/me/display-name", {
      display_name: displayName || null
    }, token);

    renderAccountProfile(result.user);
    accountMessage(form, result.message, true);
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Save Display Name";
  }
});

editUsernameForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    accountMessage(form, "Your session has expired. Please sign in again.");
    openAccountPage("signin");
    return;
  }

  button.disabled = true;
  button.textContent = "Saving...";

  try {
    const previousUsername = document
      .getElementById("profile-registered-username")
      .textContent
      .replace("Username: ", "")
      .trim();
    const result = await accountRequest("/api/me/username", {
      username: form.elements.username.value,
      current_password: form.elements.current_password.value
    }, token);

    const previousPicture =
      localStorage.getItem(profilePictureKey(previousUsername));
    if (previousPicture) {
      localStorage.setItem(
        profilePictureKey(result.user.username),
        previousPicture
      );
      localStorage.removeItem(profilePictureKey(previousUsername));
    }

    renderAccountProfile(result.user);
    form.reset();
    accountMessage(form, result.message, true);
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Save Username";
  }
});

editEmailForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    accountMessage(form, "Your session has expired. Please sign in again.");
    openAccountPage("signin");
    return;
  }

  button.disabled = true;
  button.textContent = "Changing...";

  try {
    const result = await accountRequest("/api/me/email", {
      email: form.elements.email.value,
      current_password: form.elements.current_password.value
    }, token);

    localStorage.removeItem("acumenfx_session");
    updateAccountNavigation(false);
    document.getElementById("verify-email").value = result.email;
    accountMessage(
      document.getElementById("verify-form"),
      result.message,
      true
    );
    openAccountPage("verify");
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Change Email";
  }
});

editPasswordForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    accountMessage(form, "Your session has expired. Please sign in again.");
    openAccountPage("signin");
    return;
  }

  button.disabled = true;
  button.textContent = "Changing...";

  try {
    const result = await accountRequest("/api/me/password", {
      current_password: form.elements.current_password.value,
      new_password: form.elements.new_password.value
    }, token);

    localStorage.removeItem("acumenfx_session");
    updateAccountNavigation(false);
    stopPlayer();
    closeFootballPlayer();
    openAccountPage("signin");
    accountMessage(document.getElementById("signin-form"), result.message, true);
  } catch (error) {
    accountMessage(form, error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Change Password";
  }
});

async function restoreAccountSession() {
  const token = localStorage.getItem("acumenfx_session");

  updateAccountNavigation(false);
  if (!token) return;

  try {
    await loadAccountProfile();
    const initialUrl = new URL(location.href);
    if (!initialUrl.searchParams.has("watch")) {
      activateNav("home");
      goHome();
    }
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem("acumenfx_session");
    }
    updateAccountNavigation(false);
    console.warn("Saved session could not be restored:", error.message);
  }
}

restoreAccountSession();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(error => {
    console.warn("Service worker registration failed:", error);
  });
}

