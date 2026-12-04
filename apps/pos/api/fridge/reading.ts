// Vercel Function: POST /api/fridge/reading — a fridge / freezer sensor posts its temperature (its sensor key is the only key).
import { fridgeReadingResponse } from '../../../../functions/src/fridge-handler.js';

export const POST = (request: Request): Promise<Response> => fridgeReadingResponse(request);
