export function getAccountErrorMessage(error: unknown): string {
  return getFirebaseErrorMessage(error, "complete your account request");
}

export function getFirebaseErrorMessage(error: unknown, operation: string): string {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : "";

  switch (code) {
    case "auth/email-already-in-use":
      return "An account with this email already exists. Sign in using the method you used before; if you used a password, choose Forgot password on the sign-in page.";
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/weak-password":
      return "Choose a stronger password that meets all the requirements shown.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "The email or password is incorrect. Check your details or use Forgot password.";
    case "auth/network-request-failed":
    case "unavailable":
    case "firestore/unavailable":
      return "Could not connect to Firebase. Check your internet connection and try again.";
    case "auth/too-many-requests":
    case "resource-exhausted":
      return "Firebase is temporarily limiting requests. Wait a little while, then try again.";
    case "auth/operation-not-allowed":
      return "This sign-in method is disabled. Enable it in Firebase Authentication settings.";
    case "auth/unauthorized-domain":
      return "This website's domain is not authorized in Firebase Authentication settings.";
    case "auth/popup-blocked":
      return "The sign-in popup was blocked by your browser. Allow popups for this site and try again.";
    case "auth/popup-closed-by-user":
      return "The sign-in window was closed before sign-in completed.";
    case "failed-precondition":
    case "firestore/failed-precondition":
      return `Firebase is not ready to ${operation}. Check that Firestore is created and configured.`;
    case "permission-denied":
    case "firestore/permission-denied":
      return `Firebase denied permission to ${operation}. Check that the Firestore database exists and the project's security rules are deployed.`;
    case "unauthenticated":
      return "Your Firebase sign-in has expired. Sign in again, then retry.";
    default:
      return error instanceof Error
        ? error.message
        : `Could not ${operation}. Please try again.`;
  }
}

export function getProfileSetupErrorMessage(error: unknown): string {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : "";

  if (code === "permission-denied" || code === "firestore/permission-denied") {
    return "Your Firebase account is active, but Firestore blocked saving its profile. Create the Firestore database if needed, then deploy this project's rules with `firebase deploy --only firestore:rules --project YOUR_PROJECT_ID`. Sign in again afterward; do not create another account.";
  }

  if (
    code === "unavailable" ||
    code === "deadline-exceeded" ||
    code === "firestore/unavailable"
  ) {
    return "Your Firebase account is active, but Firestore could not be reached to save its profile. Check that the database exists and is reachable, then sign in again; do not create another account.";
  }

  return "Your Firebase account is active, but its profile could not be saved. Check that Firestore is created and this project's rules are deployed, then sign in again; do not create another account.";
}
