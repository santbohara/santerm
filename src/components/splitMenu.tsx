import { Columns2, Grid2x2, Grid3x2, LayoutGrid } from "lucide-react";
import { SPLIT_SIZES } from "../lib/split";
import type { MenuItem } from "./ContextMenu";

const ICONS = { 2: Columns2, 4: Grid2x2, 6: Grid3x2, 8: LayoutGrid };

/** "Split into N" for every size bigger than what is already open. */
export function splitItems(pick: (count: number) => void, open = 1, disabled = false): MenuItem[] {
  return SPLIT_SIZES.filter((n) => n > open).map((n) => {
    const Icon = ICONS[n];
    return { label: `Split into ${n}`, icon: <Icon size={14} />, disabled, onClick: () => pick(n) };
  });
}
