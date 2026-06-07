import { t } from "./i18n.js";

export class OrganizeCancelledError extends Error {
  constructor(message = t("errors.organize.cancelled")) {
    super(message);
    this.name = "OrganizeCancelledError";
  }
}

export function isOrganizeCancelled(err) {
  return err?.name === "OrganizeCancelledError"
    || /cancelad|aborted|abort|interrumpid/i.test(err?.message ?? "");
}
