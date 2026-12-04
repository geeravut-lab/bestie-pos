// Vercel Function: POST /api/stock/delivery-note — AI draft of goods-in lines from a delivery-note photo (stock.manage; a person confirms every line).
import { deliveryNoteResponse } from '../../../../functions/src/delivery-note-handler.js';

export const POST = (request: Request): Promise<Response> => deliveryNoteResponse(request);
