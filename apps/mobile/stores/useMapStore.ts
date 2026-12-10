import { create } from "zustand";

import type { PublishedVersions } from "@/services/tiles/TileVersions";
import type { BBox, DownloadedRegion, LatLng } from "@bugrout/shared";

/**
 *
 */
interface MapState {
  /** Current map viewport bbox */
  viewport: BBox | null;
  /** Currently active/displayed region */
  activeRegion: DownloadedRegion | null;
  /** Whether offline tiles are loaded and ready */
  tilesLoaded: boolean;
  /** Published tile versions from the last manifest fetch; null until one succeeds */
  publishedVersions: PublishedVersions | null;
  /**
   * A point the user just tapped on the map, waiting for the destination
   * picker to open with it selected (#307).
   *
   * It travels through the store, not as `pinLat`/`pinLng` route params:
   * route params are also reachable as a `bugrout://destination?…` deep link,
   * so any app or web page could open the picker with a destination already
   * chosen. Only an in-app tap can set this. The picker consumes it and clears
   * it, so the next Bug Out opens an empty picker.
   */
  droppedPin: LatLng | null;

  setViewport: (bbox: BBox) => void;
  setActiveRegion: (region: DownloadedRegion | null) => void;
  setTilesLoaded: (loaded: boolean) => void;
  setPublishedVersions: (versions: PublishedVersions) => void;
  /** Hand a tapped point to the destination picker, or clear it once consumed. */
  setDroppedPin: (point: LatLng | null) => void;
}

export /**
 *
 */
const useMapStore = create<MapState>((set) => ({
  viewport: null,
  activeRegion: null,
  tilesLoaded: false,
  publishedVersions: null,
  droppedPin: null,

  setViewport: (bbox) => {
    set({ viewport: bbox });
  },
  setActiveRegion: (region) => {
    set({ activeRegion: region });
  },
  setTilesLoaded: (loaded) => {
    set({ tilesLoaded: loaded });
  },
  setPublishedVersions: (versions) => {
    set({ publishedVersions: versions });
  },
  setDroppedPin: (point) => {
    set({ droppedPin: point });
  },
}));
