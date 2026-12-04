// Vercel Function: GET /api/v1/daily?date= — the holding-company portal's daily summary per shop, for an API key with the scope daily.
import { publicApiResponse } from '../../../../functions/src/public-api-handler.js';

export const GET = (request: Request): Promise<Response> => publicApiResponse(request, 'daily');
