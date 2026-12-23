export type ProfileFamily = 'W' | 'IPE' | 'HEB' | 'UPN';

export interface SteelProfileSpec {
  id: string;
  label: string;
  family: ProfileFamily;
  /** Altura total del perfil h (mm) */
  depthMm: number;
  /** Ancho del ala b (mm) */
  widthMm: number;
  /** Espesor del ala tf (mm) */
  flangeThkMm: number;
  /** Espesor del alma tw (mm) */
  webThkMm: number;
  /** Peso lineal nominal (kg/m) */
  weightKgPerM: number;
}

export const PROFILE_FAMILIES: ProfileFamily[] = ['IPE', 'HEB', 'W', 'UPN'];

export const STEEL_PROFILES: SteelProfileSpec[] = [
  // Serie IPE (vigas europeas)
  { id: 'IPE160', label: 'IPE 160', family: 'IPE', depthMm: 160, widthMm: 82, flangeThkMm: 7.4, webThkMm: 5.0, weightKgPerM: 15.8 },
  { id: 'IPE200', label: 'IPE 200', family: 'IPE', depthMm: 200, widthMm: 100, flangeThkMm: 8.5, webThkMm: 5.6, weightKgPerM: 22.4 },
  { id: 'IPE240', label: 'IPE 240', family: 'IPE', depthMm: 240, widthMm: 120, flangeThkMm: 9.8, webThkMm: 6.2, weightKgPerM: 30.7 },
  { id: 'IPE300', label: 'IPE 300', family: 'IPE', depthMm: 300, widthMm: 150, flangeThkMm: 10.7, webThkMm: 7.1, weightKgPerM: 42.2 },

  // Serie HEB (columnas ala ancha europeas)
  { id: 'HEB160', label: 'HEB 160', family: 'HEB', depthMm: 160, widthMm: 160, flangeThkMm: 13.0, webThkMm: 8.0, weightKgPerM: 42.6 },
  { id: 'HEB200', label: 'HEB 200', family: 'HEB', depthMm: 200, widthMm: 200, flangeThkMm: 15.0, webThkMm: 9.0, weightKgPerM: 61.3 },
  { id: 'HEB240', label: 'HEB 240', family: 'HEB', depthMm: 240, widthMm: 240, flangeThkMm: 17.0, webThkMm: 10.0, weightKgPerM: 83.2 },
  { id: 'HEB300', label: 'HEB 300', family: 'HEB', depthMm: 300, widthMm: 300, flangeThkMm: 19.0, webThkMm: 11.0, weightKgPerM: 117.0 },

  // Serie W (perfiles americanos AISC)
  { id: 'W6x15', label: 'W6×15', family: 'W', depthMm: 152, widthMm: 152, flangeThkMm: 6.6, webThkMm: 5.8, weightKgPerM: 22.3 },
  { id: 'W8x31', label: 'W8×31', family: 'W', depthMm: 203, widthMm: 203, flangeThkMm: 11.0, webThkMm: 7.2, weightKgPerM: 46.1 },
  { id: 'W10x49', label: 'W10×49', family: 'W', depthMm: 254, widthMm: 254, flangeThkMm: 14.2, webThkMm: 8.6, weightKgPerM: 72.9 },
  { id: 'W12x65', label: 'W12×65', family: 'W', depthMm: 307, widthMm: 305, flangeThkMm: 15.4, webThkMm: 9.9, weightKgPerM: 96.7 },

  // Serie UPN (canales para arriostramientos y dinteles)
  { id: 'UPN140', label: 'UPN 140', family: 'UPN', depthMm: 140, widthMm: 60, flangeThkMm: 10.0, webThkMm: 7.0, weightKgPerM: 16.0 },
  { id: 'UPN200', label: 'UPN 200', family: 'UPN', depthMm: 200, widthMm: 75, flangeThkMm: 11.5, webThkMm: 8.5, weightKgPerM: 25.3 },
  { id: 'UPN260', label: 'UPN 260', family: 'UPN', depthMm: 260, widthMm: 90, flangeThkMm: 14.0, webThkMm: 10.0, weightKgPerM: 37.9 }
];

const BY_ID = new Map(STEEL_PROFILES.map((p) => [p.id, p]));
const DEFAULT_PROFILE = BY_ID.get('IPE200')!;

export function getSteelProfile(id?: string): SteelProfileSpec {
  return (id && BY_ID.get(id)) || DEFAULT_PROFILE;
}

export function profilesByFamily(family: ProfileFamily): SteelProfileSpec[] {
  return STEEL_PROFILES.filter((p) => p.family === family);
}
