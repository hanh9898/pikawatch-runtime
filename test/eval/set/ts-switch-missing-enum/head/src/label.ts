import type { State } from './status';
export function label(s: State) {
  switch (s) {
    case 'open': return 'Open';
    case 'closed': return 'Closed';
  }
}
