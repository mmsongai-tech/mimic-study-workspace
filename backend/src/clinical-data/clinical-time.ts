/**
 * Milliseconds of a MIMIC timestamp. MIMIC times are de-identified clock times without a time zone, so they are placed on one fixed
 * (UTC) line: differences between them never depend on the time zone or daylight-saving rules of the computer that runs the analysis.
 * A value that states its own offset keeps it. Any other value JavaScript can read is read as before.
 */
export const clinicalTime = (value: string): number => {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) return Date.parse(`${text}T00:00:00Z`);
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/u.exec(text);
  return Date.parse(local ? `${local[1]}T${local[2]}Z` : text);
};
