const DEFAULT_PITCH_CURRENCY = 'ARS';

// Canchas aliadas de Mi Potrero (las que aparecen para elegir al crear un partido).
const PITCHES = [
  { id: 'mendoza-futbol', name: 'Mendoza Fútbol', price: 5500, currency: DEFAULT_PITCH_CURRENCY, allied: true },
  { id: 'la-cantera', name: 'La Cantera', price: 5500, currency: DEFAULT_PITCH_CURRENCY, allied: true },
  { id: 'marista-camp', name: 'Marista Camp', price: 5500, currency: DEFAULT_PITCH_CURRENCY, allied: true },
];

const pitchMap = new Map(PITCHES.map((pitch) => [pitch.id, pitch]));

const getPitchById = (id) => {
  if (!id) return null;
  return pitchMap.get(id) || null;
};

module.exports = {
  PITCHES,
  getPitchById,
  DEFAULT_PITCH_CURRENCY,
};
