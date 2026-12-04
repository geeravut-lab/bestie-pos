// A page can ask the NEXT page to open one of its panels when it shows (e.g. the menu page's "Tables, zones and floor plan"
// link opens the floor plan with its table manager already open). Kept for this tab only; read once.
const PREFIX = 'bestie-open:';

export function askOpenOnArrival(panel: string): void {
  try {
    sessionStorage.setItem(PREFIX + panel, '1');
  } catch {
    /* storage refused: the page still opens, the panel stays closed */
  }
}

export function takeOpenOnArrival(panel: string): boolean {
  try {
    const v = sessionStorage.getItem(PREFIX + panel) === '1';
    sessionStorage.removeItem(PREFIX + panel);
    return v;
  } catch {
    return false;
  }
}
