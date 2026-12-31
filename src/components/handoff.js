// What one component hands to the window it opens: set it, then setActiveModal().
export const handoff = {
  confirm: null,            // { message, onConfirm }
  importedSchema: null,     // { measurements, rows }
  editMeasurementId: null,
};

export const setEditMeasurementId = (id) => { handoff.editMeasurementId = id; };
