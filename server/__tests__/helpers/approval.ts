import assert from 'node:assert/strict';

/**
 * Obtains a real server-issued frame approval through POST /api/studio/approve-frame (real byte inspection,
 * real ffmpeg decode, real signature). Only the depiction SCAN is a stand-in (see passingScanner): the Gemini
 * vision service is an external paid-quota API. The scanner's own fail-closed behaviour is tested in imageApproval.test.ts.
 */
export async function approvedFrame(baseUrl: string, bearer: string, pngDataUrl: string): Promise<{ pngDataUrl: string; approvalToken: string }> {
  const res = await fetch(`${baseUrl}/api/studio/approve-frame`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pngDataUrl }),
  });
  const body = (await res.json()) as { approvalToken?: string; error?: string };
  assert.equal(res.status, 200, `approve-frame failed: ${body.error}`);
  return { pngDataUrl, approvalToken: body.approvalToken as string };
}

export const passingScanner = async () => ({ ok: true, reason: 'test scanner: no figures' });
