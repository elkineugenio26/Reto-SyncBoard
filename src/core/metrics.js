// Reductor puro de métricas: (métricas, etiquetas) -> métricas. Se usa con `scan` de RxJS.

export const emptyMetrics = () => ({
  messagesIn: 0,
  joins: 0,
  leaves: 0,
  opsAccepted: 0,
  opsRejected: 0,
  conflicts: 0,
  cursors: 0,
  invalid: 0,
  internalErrors: 0,
});

const tagToField = {
  'message.in': 'messagesIn',
  join: 'joins',
  leave: 'leaves',
  'op.accepted': 'opsAccepted',
  'op.rejected': 'opsRejected',
  'op.conflict': 'conflicts',
  cursor: 'cursors',
  'message.invalid': 'invalid',
  'internal.error': 'internalErrors',
};

export const metricsReducer = (metrics, tags) =>
  tags.reduce((acc, tag) => {
    const field = Object.hasOwn(tagToField, tag) ? tagToField[tag] : null;
    return field ? { ...acc, [field]: acc[field] + 1 } : acc;
  }, metrics);
