export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordRequirement = {
  label: string;
  met: boolean;
};

export function getPasswordRequirements(password: string): PasswordRequirement[] {
  return [
    { label: `At least ${PASSWORD_MIN_LENGTH} characters`, met: password.length >= PASSWORD_MIN_LENGTH },
    { label: "At most 128 characters", met: password.length <= PASSWORD_MAX_LENGTH },
    { label: "An uppercase letter", met: /[A-Z]/.test(password) },
    { label: "A lowercase letter", met: /[a-z]/.test(password) },
    { label: "A number", met: /\d/.test(password) },
    { label: "A symbol (not a space)", met: /[^A-Za-z0-9\s]/.test(password) },
  ];
}

export function meetsPasswordPolicy(password: string): boolean {
  return getPasswordRequirements(password).every((requirement) => requirement.met);
}
