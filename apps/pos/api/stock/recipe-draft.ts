// Vercel Function: POST /api/stock/recipe-draft — AI draft of a recipe from text (stock.manage; a person confirms every line).
import { recipeDraftResponse } from '../../../../functions/src/recipe-ai-handler.js';

export const POST = (request: Request): Promise<Response> => recipeDraftResponse(request);
