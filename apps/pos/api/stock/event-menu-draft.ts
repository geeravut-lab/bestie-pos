// Vercel Function: POST /api/stock/event-menu-draft — AI draft of an event menu from the chef's text or a photo (stock.manage; a person ticks every line).
import { eventMenuDraftResponse } from '../../../../functions/src/event-menu-ai-handler.js';

export const POST = (request: Request): Promise<Response> => eventMenuDraftResponse(request);
