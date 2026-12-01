// Shared SVG geometry (viewBox 0 0 120 120) for the Black Pearl watermark silhouette
// Used by both SuitArtwork.tsx (in-app cards) and cardExporter.ts (700x1050 JPG export).

export const BLACK_PEARL_VIEWBOX = 120;

export const BLACK_PEARL_FILLED_PATHS: readonly string[] = [
  // Sleek hull with raised stern castle and curving bow
  'M 23 75 C 28 77, 42 78, 58 78 C 74 78, 86 74, 99 67 L 104 68 L 100 81 C 97 86, 89 88, 76 88 L 36 88 C 28 88, 24 83, 23 75 Z',
  // Bowsprit jutting forward-left
  'M 25 76 L 6 61 L 7 63.5 L 24 78.5 Z',
  // Outer jib sail
  'M 9 62 Q 24 44 43 31 Q 32 51 23 68 Z',
  // Inner fore staysail
  'M 21 69 Q 31 53 43 41 Q 35 58 29 72 Z',
  // Foremast square sails (course, topsail, topgallant)
  'M 34 62 Q 43 63 51 62 Q 48 70 50 74 Q 42 71 32 74 Q 30 68 34 62 Z',
  'M 35 48 Q 43 49 51 48 Q 48 55 50 59 Q 42 57 33 59 Q 32 54 35 48 Z',
  'M 37 36 Q 43 37 49 36 Q 47 42 49 45 Q 43 43 36 45 Q 35 41 37 36 Z',
  // Mainmast square sails (course, topsail, topgallant, royal)
  'M 54 61 Q 65 62 75 61 Q 72 70 74 74 Q 63 71 52 74 Q 50 67 54 61 Z',
  'M 55 45 Q 65 46 74 45 Q 71 53 74 58 Q 64 56 53 58 Q 52 52 55 45 Z',
  'M 57 31 Q 65 32 72 31 Q 70 38 72 42 Q 64 40 56 42 Q 55 37 57 31 Z',
  'M 60 21 Q 66 22 71 21 Q 69 26 70 29 Q 65 28 59 29 Q 59 25 60 21 Z',
  // Mizzen topsail & spanker (gaff sail)
  'M 79 45 Q 86 46 92 45 Q 90 51 91 55 Q 85 54 78 55 Q 77 50 79 45 Z',
  'M 86 52 L 106 44 Q 104 55 106 65 L 85 68 Z',
  // Mainmast tattered pirate pennant fluttering aft
  'M 66 16 Q 74 15 82 18 Q 76 20 80 21 Q 72 19 66 19 Z',
  // Stern lantern silhouette
  'M 102 63 L 105 63 L 104 68 L 101 68 Z',
];

export const BLACK_PEARL_RIGGING_PATHS: readonly string[] = [
  // Three raked masts
  'M 42 77 L 44 28',
  'M 63 77 L 66 16',
  'M 85 74 L 88 32',
  // Yards & gaff/boom spars
  'M 33 62 L 52 62 M 34 48 L 52 48 M 36 36 L 50 36',
  'M 53 61 L 76 61 M 54 45 L 75 45 M 56 31 L 73 31 M 59 21 L 71 21',
  'M 78 45 L 93 45 M 86 52 L 107 43.5 M 85 68 L 107 65',
  // Forestays, backstays & rigging lines
  'M 6 61 L 44 29 M 16 67 L 43 40 M 44 29 L 66 17 L 88 33 L 101 67',
  // Crow's nests
  'M 40.5 47 H 46.5 M 62 44 H 68 M 84 44 H 89',
  // Subtle ocean waterline shadow ripples below keel
  'M 20 90 Q 48 92 78 90 Q 94 89 106 90',
  'M 28 94 Q 58 96 96 94',
];

// Tiny parchment cutouts for stern quarter-gallery windows
export const BLACK_PEARL_CUTOUT_RECTS: readonly { x: number; y: number; w: number; h: number }[] = [
  { x: 90, y: 72, w: 2.4, h: 3.2 },
  { x: 94, y: 71.2, w: 2.4, h: 3.2 },
  { x: 97.6, y: 70.5, w: 2, h: 3 },
];
