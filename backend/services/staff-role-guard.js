const SUPER_ADMIN = "super admin";
const TECHNICAL_DEVELOPER = "technical developer";

function roleOf(value) {
  return String(value || "").trim().toLowerCase();
}

export function staffChangeDenied({ actor, target = null, nextRole = "", remove = false }) {
  const actorRole = roleOf(actor?.role);
  if (actorRole === SUPER_ADMIN) return "";
  const currentRole = roleOf(target?.role);
  const requestedRole = roleOf(nextRole);
  if (currentRole === SUPER_ADMIN || requestedRole === SUPER_ADMIN) {
    return "Only a Super Admin can change a Super Admin account";
  }
  if (requestedRole === TECHNICAL_DEVELOPER && currentRole !== TECHNICAL_DEVELOPER) {
    return "Only a Super Admin can assign the Technical Developer role";
  }
  if (currentRole === TECHNICAL_DEVELOPER && (remove || actorRole !== TECHNICAL_DEVELOPER)) {
    return "Only a Super Admin can change this Technical Developer account";
  }
  return "";
}
