import ornamentUrl from "../assets/lecturn-glass-constellations.svg";

/** Engraved instruments that swing into place on mount, then rest. Change `key` to replay. */
export function CelestialOrnaments() {
  return (
    <div className="lecturn-celestial-ornaments" aria-hidden="true">
      {(["astrolabe", "orrery", "compass"] as const).map((instrument) => (
        <svg
          key={instrument}
          className={`lecturn-celestial-instrument lecturn-celestial-${instrument}`}
          viewBox="0 0 512 512"
          focusable="false"
        >
          <use href={`${ornamentUrl}#${instrument}`} />
        </svg>
      ))}
    </div>
  );
}
