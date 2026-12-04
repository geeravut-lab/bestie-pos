// Vercel Function: GET|POST /api/guest/rate — the dishes behind a bill's rating link (`/rate/<token>`) and their stars.
import { guestRateLinkResponse } from '../../../../functions/src/rate-link-handler.js';

export const GET = (request: Request): Promise<Response> => guestRateLinkResponse(request);
export const POST = (request: Request): Promise<Response> => guestRateLinkResponse(request);
