/**
 * The owner's rule about images is his, set for religious reasons: no depictions of figures.
 *
 * On 6 Dec 2026 he answered the open question about code-drawn scenes with "راجع انتا" (you review it), so the review
 * of frames the app draws itself (text and shapes, no imported image) is ours to make, and it is recorded against his
 * instruction below. Any scene carrying an imported image keeps the mandatory vision check and never takes this path.
 */
export const OWNER_INSTRUCTION_REF =
  'wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUMzQzMxNUNCRjU1NTNGNEQ4QUFCMUI3NENCNDVBRjEA';

/** SHA-256 of a PNG data URL, matching how the server hashes the frame bytes it inspects. */
export async function sha256OfPng(dataUrl: string): Promise<string> {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
