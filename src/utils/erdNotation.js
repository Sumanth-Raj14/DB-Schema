/**
 * erdNotation.js — relationship endpoint markers for the four ER notations.
 *
 * The diagram only ever drew crow's foot. That is the right default, but the
 * notation is not cosmetic: a reader trained on IDEF1X reads a filled circle as
 * "child in an identifying relationship", and DataGrip/DbSchema/Erwin all let
 * you switch. Getting it wrong makes the diagram say something untrue.
 *
 * Pure: cardinality in, SVG path/marker description out. No DOM, no CSS vars.
 */

export const NOTATIONS = [
  { id: 'crowsfoot', label: "Crow's foot", hint: 'The default. Fork = many, bar = one, circle = optional.' },
  { id: 'idef1x',    label: 'IDEF1X',      hint: 'US federal / Erwin standard. Filled circle marks the child end.' },
  { id: 'uml',       label: 'UML',         hint: 'Class-diagram style. Multiplicity written as text (1, 0..1, *).' },
  { id: 'chen',      label: 'Chen',        hint: 'Academic. Cardinality written as 1 / N beside the line.' },
];

export const NOTATION_IDS = NOTATIONS.map((n) => n.id);

/**
 * Describe one end of a relationship.
 *
 * @param {object} spec
 *   - many: true when this end is the "many" side
 *   - optional: true when there may be none at this end, false when there must
 *     be one, null when the database does not say (the child end: no foreign
 *     key demands that a parent has children)
 *   - identifying: true when the FK is part of the child's primary key
 * @param {string} notation
 * @param {object} geo  { x, y, dx, dy } — the endpoint and the unit vector
 *                      pointing back along the line, so markers face outward.
 *                      k scales the marker down where there is little room.
 * @returns {{ paths: string[], circles: object[], labels: object[] }}
 */
export function endpointMarker(spec, notation, geo) {
  const { many = false, optional = false, identifying = false } = spec || {};
  const { x, y, dx, dy, k = 1 } = geo;
  // Perpendicular, for drawing bars across the line.
  const px = -dy;
  const py = dx;

  const out = { paths: [], circles: [], labels: [] };
  const r = (v) => Math.round(v * 100) / 100;
  const at = (d, off = 0) => ({ x: r(x + (dx * d + px * off) * k), y: r(y + (dy * d + py * off) * k) });
  const bar = (d, half) => { const a = at(d, half), b = at(d, -half); out.paths.push(`M ${a.x} ${a.y} L ${b.x} ${b.y}`); };

  switch (notation) {
    case 'idef1x': {
      // A filled circle at the child (many) end; nothing at the parent end.
      // Optional relationships get a diamond at the parent instead.
      if (many) out.circles.push({ ...at(6), r: 4.5 * k, fill: true });
      else if (optional) {
        const a = at(0), b = at(7, 5), c = at(14), d = at(7, -5);
        out.paths.push(`M ${a.x} ${a.y} L ${b.x} ${b.y} L ${c.x} ${c.y} L ${d.x} ${d.y} Z`);
      }
      if (identifying === false && many) {
        // Non-identifying: dashed line is handled by the caller; nothing extra here.
      }
      break;
    }

    case 'uml': {
      // No shape — UML writes the multiplicity as text next to the line.
      const p = at(12, -8);
      out.labels.push({ x: p.x, y: p.y, text: many ? (optional === false ? '1..*' : optional ? '0..*' : '*') : (optional === false ? '1' : '0..1') });
      break;
    }

    case 'chen': {
      const p = at(12, -8);
      out.labels.push({ x: p.x, y: p.y, text: many ? 'N' : '1' });
      break;
    }

    case 'crowsfoot':
    default: {
      if (many) {
        // Three toes on the card, joined where the line arrives.
        const heel = at(11);
        for (const toe of [at(0, 6), at(0), at(0, -6)]) out.paths.push(`M ${heel.x} ${heel.y} L ${toe.x} ${toe.y}`);
      } else bar(7, 5.5); // a bar across the line = at most one
      // Further back: a hollow circle = may be none, a second bar = at least one.
      // Left out where the marker is squeezed: two marks 3 px apart are a blot.
      if (k < 0.7) break;
      if (optional) out.circles.push({ ...at(many ? 15 : 14.5), r: 3.5 * k, fill: false });
      else if (optional === false) bar(many ? 15 : 12, 5.5);
      break;
    }
  }
  return out;
}

/**
 * The unit vector along the last leg of an orthogonal path, so a marker at the
 * endpoint points the right way. Falls back to horizontal for a degenerate path.
 */
export function endDirection(fromPt, toPt) {
  const dx = fromPt.x - toPt.x;
  const dy = fromPt.y - toPt.y;
  const len = Math.hypot(dx, dy);
  if (!len) return { dx: 1, dy: 0 };
  return { dx: dx / len, dy: dy / len };
}

/** Whether this notation wants a dashed line for a non-identifying relationship. */
export function dashesNonIdentifying(notation) {
  return notation === 'idef1x';
}

/** One-line legend text, shown under the notation picker. */
export function notationHint(id) {
  return (NOTATIONS.find((n) => n.id === id) || NOTATIONS[0]).hint;
}
