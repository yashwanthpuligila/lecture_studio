/**
 * FFmpeg echoes the ingest URL (which ends in the secret stream key) in its error lines.
 * Strip the key before anything is logged.
 */
export function redactStreamKey(text: string, streamKey?: string): string {
  let out = text;
  const key = streamKey?.trim();
  if (key) out = out.split(key).join('****');
  // Also catch the key by position: rtmp(s)://host/app/<key>
  return out.replace(/(rtmps?:\/\/[^\s/]+\/[^\s/]+\/)[^\s'"]+/gi, '$1****');
}
