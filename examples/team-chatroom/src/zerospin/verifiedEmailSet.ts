export function verifiedEmailSet(emails: readonly string[]) {
  return new Set(
    emails.map(email => email.trim().toLowerCase()).filter(Boolean),
  );
}
