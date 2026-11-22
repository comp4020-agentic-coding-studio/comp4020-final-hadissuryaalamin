export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error.code === "23505" || error.code === "SQLITE_CONSTRAINT_UNIQUE");
}

export function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error.code === "23503" || error.code === "SQLITE_CONSTRAINT_FOREIGNKEY");
}
