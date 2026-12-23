import type { Item } from '@shoplist/contract';

/** "×3" for pieces (the original look), "1.5 kg" for measured units. */
export function formatQuantity(item: Pick<Item, 'quantity' | 'unit'>): string {
  return item.unit === 'pcs' ? `×${item.quantity}` : `${item.quantity} ${item.unit}`;
}
