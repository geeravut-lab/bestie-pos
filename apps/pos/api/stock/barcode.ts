// Vercel Function: GET /api/stock/barcode — product name / unit / pack size for a barcode (stock.manage; a draft only).
import { barcodeLookupResponse } from '../../../../functions/src/barcode-lookup-handler.js';

export const GET = (request: Request): Promise<Response> => barcodeLookupResponse(request);
