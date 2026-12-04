// Vercel Function: GET|POST /api/guest/order-status — the order a kiosk / online-order page placed, and its rating link once paid.
import { guestOrderStatusResponse } from '../../../../functions/src/rate-link-handler.js';

export const GET = (request: Request): Promise<Response> => guestOrderStatusResponse(request);
export const POST = (request: Request): Promise<Response> => guestOrderStatusResponse(request);
