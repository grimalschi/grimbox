// What stands beside a page: the sidebar with the boxes, and in a box its panel. Where there is no room for one of them,
// it is hidden and lies over the page once it is asked for.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { Menu, PanelLeft } from 'lucide-react';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';

type Side = 'sidebar' | 'panel';

// `over` is the one that lies over the page. The panel can be put away where there is room for it, too.
const Sides = createContext<{ over?: Side; isPutAway: boolean; turn: (side: Side) => void }>({ isPutAway: false, turn: () => {} });
export const useSides = () => useContext(Sides);

export function WithSides({ children }: { children: ReactNode }) {
  const [over, setOver] = useState<Side>();
  const [isPutAway, setPutAway] = useState(false);
  // Whoever has chosen something wants to see it, also if it is what was open before.
  const { key } = useLocation();
  useEffect(() => setOver(undefined), [key]);
  const turn = (side: Side) => {
    if (side === 'panel' && matchMedia('(min-width: 64rem)').matches) setPutAway(!isPutAway);
    else setOver(over === side ? undefined : side);
  };
  return <Sides value={{ over, isPutAway, turn }}>{children}</Sides>;
}

const LOOK = { variant: 'ghost', size: 'icon-sm' } as const;

export function SidebarButton() {
  const { turn } = useSides();
  return <Button {...LOOK} className="-ml-1 text-muted-foreground md:hidden" title="Show the boxes" aria-label="Show the boxes" onClick={() => turn('sidebar')}><Menu /></Button>;
}

// It stands in the panel, and where that is hidden, above the page.
export function PanelButton({ isInside }: { isInside?: boolean }) {
  const { isPutAway, turn } = useSides();
  const label = isInside ? 'Hide the chats' : 'Show the chats';
  return <Button {...LOOK} className={cn('text-muted-foreground', !isInside && !isPutAway && 'lg:hidden')} title={label} aria-label={label} onClick={() => turn('panel')}><PanelLeft /></Button>;
}

// The same over something that has all the room, where one of them is hidden.
export function SideButtons() {
  const { isPutAway } = useSides();
  return <div className={cn('absolute bottom-3 left-3 flex gap-0.5 rounded-lg border bg-popover p-0.5 shadow-[0_2px_10px_rgb(15_15_15/0.12)] *:ml-0', !isPutAway && 'lg:hidden')}><SidebarButton /><PanelButton /></div>;
}
