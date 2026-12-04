// Vercel Function: GET|POST /api/guest/dish-rating — star ratings per dish on the guest table page (the table token is the only key).
import { guestDishRatingResponse } from '../../../../functions/src/dish-rating-handler.js';

export const GET = (request: Request): Promise<Response> => guestDishRatingResponse(request);
export const POST = (request: Request): Promise<Response> => guestDishRatingResponse(request);
