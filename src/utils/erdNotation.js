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
 *   - optional: true when the relationship is nullable on this end
 *   - identifying: true when the FK is part of the child's primary key
 * @param {string} notation
 * @param {object} geo  { x, y, dx, dy } — the endpoint and the unit vector
 *                      pointing back along the line, so markers face outward.
 * @returns {{ paths: string[], circles: object[], labels: object[] }}
 */
export function endpointMarker(spec, notation, geo) {
  const { many = false, optional = false, identifying = false } = spec || {};
  const { x, y, dx, dy } = geo;
  // Perpendicular, for drawing bars across the line.
  const px = -dy;
  const py = dx;

  const out = { paths: [], circles: [], labels: [] };
  const at = (d, off = 0) => ({ x: x + dx * d + px * off, y: y + dy * d + py * off });

  switch (notation) {
    case 'idef1x': {
      // A filled circle at the child (many) end; nothing at the parent end.
      // Optional relationships get a diamond at the parent instead.
      if (many) out.circles.push({ ...at(6), r: 4.5, fill: true });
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
      out.labels.push({ x: p.x, y: p.y, text: many ? (optional ? '0..*' : '1..*') : (optional ? '0..1' : '1') });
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
        // Three prongs fanning back from the endpoint.
        const tip = at(0);
        const base = at(11);
        const up = at(11, 5.5);
        const dn = at(11, -5.5);
        out.paths.push(`M ${tip.x} ${tip.y} L ${up.x} ${up.y}`);
        out.paths.push(`M ${tip.x} ${tip.y} L ${dn.x} ${dn.y}`);
        out.paths.push(`M ${tip.x} ${tip.y} L ${base.x} ${base.y}`);
      } else {
        // A bar across the line = exactly one.
        const a = at(9, 5);
        const b = at(9, -5);
        out.paths.push(`M ${a.x} ${a.y} L ${b.x} ${b.y}`);
      }
      // A hollow circle further back = zero allowed.
      if (optional) out.circles.push({ ...at(17), r: 4, fill: false });
      else {
        const a = at(16, 5);
        const b = at(16, -5);
        out.paths.push(`M ${a.x} ${a.y} L ${b.x} ${b.y}`);
      }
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
