// What a box uses of others, and what it offers them.
import { useBox } from '@/pages/box.tsx';
import { Connections } from '@/components/connections.tsx';
import { Offers } from '@/components/offers.tsx';
import { PartOfBox } from '@/components/page.tsx';

export function BoxConnectionsPage() {
  const { data } = useBox();
  if (!data) return null;
  return <PartOfBox title="Connections"><Connections box={data} connections={data.connections} /><Offers box={data} /></PartOfBox>;
}
