/* Handoff used by Sidebar to tell MeasurementModal (Modals.jsx) which measurement
   to edit. window.__editMeasurementId stays the single store because Diagram.jsx
   and PropertiesPanel.jsx also assign it directly. */
export function setEditMeasurementId(id) {
  window.__editMeasurementId = id;
}
