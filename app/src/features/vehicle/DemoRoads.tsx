import roads from '../../data/roadIllustration.json';

// The demo and desktop widget share this schematic illustration, never a real route.
export function DemoRoads() {
  return <svg className="demo-roads" preserveAspectRatio="xMidYMid slice" aria-hidden="true" width="354" height="198" viewBox="0 0 354 198" fill="none">
    {roads.map(({ role, width, light, path }) => {
      const color = 'var(--map-' + role + ',' + light + ')';
      return <path key={role + width} d={path} fill={width ? 'none' : color}
        stroke={width ? color : undefined} strokeWidth={width} strokeLinejoin="round" strokeLinecap="round" />;
    })}
  </svg>;
}
