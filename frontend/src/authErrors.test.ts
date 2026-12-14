import { describe, expect, it } from "vitest";
import {
  getAccountErrorMessage,
  getFirebaseErrorMessage,
  getProfileSetupErrorMessage,
} from "./authErrors";

describe("account error messages", () => {
  it("explains how to proceed when the email is already registered", () => {
    const message = getAccountErrorMessage({
      code: "auth/email-already-in-use",
      message: "Firebase: Error (auth/email-already-in-use).",
    });

    expect(message).toContain("Sign in using the method you used before");
    expect(message).not.toContain("Firebase:");
  });

  it("preserves actionable non-duplicate errors", () => {
    expect(getAccountErrorMessage(new Error("Firebase is not configured."))).toBe(
      "Firebase is not configured.",
    );
  });

  it("explains how to recover when Firestore rules block profile creation", () => {
    const message = getProfileSetupErrorMessage({
      code: "permission-denied",
    });

    expect(message).toContain("deploy this project's rules");
    expect(message).toContain("do not create another account");
  });

  it("distinguishes a Firestore connectivity failure", () => {
    expect(getProfileSetupErrorMessage({ code: "unavailable" })).toContain(
      "Firestore could not be reached",
    );
  });

  it("translates common Firebase sign-in failures into actionable messages", () => {
    expect(
      getFirebaseErrorMessage(
        { code: "auth/network-request-failed" },
        "sign in",
      ),
    ).toContain("Check your internet connection");
    expect(
      getFirebaseErrorMessage({ code: "auth/too-many-requests" }, "sign in"),
    ).toContain("Wait a little while");
  });
});
