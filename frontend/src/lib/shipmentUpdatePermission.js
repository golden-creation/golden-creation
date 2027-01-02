export function shipmentUpdatePermissionAvailable(quote) {
  return quote?.shipmentUpdatePermissionAvailable === true;
}

export function readShipmentUpdatePermission(form = {}, available = false) {
  if (available !== true) return {};
  return {
    shipmentUpdatesAsked: true,
    shipmentEmailUpdates: form.shipmentEmailUpdates === true,
    shipmentSmsUpdates: form.shipmentSmsUpdates === true,
  };
}
