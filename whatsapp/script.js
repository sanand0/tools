import saveform from "https://cdn.jsdelivr.net/npm/saveform@1.2";

const form = document.getElementById("whatsapp-form");
const phone = document.getElementById("phoneNumber");
saveform("#whatsapp-form");

// wa.me needs the bare international number: digits only, no +, spaces or dashes
const digits = () => phone.value.replace(/\D/g, "");

phone.addEventListener("input", () => phone.setCustomValidity(""));
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (digits().length < 7) {
    phone.setCustomValidity("Enter the full number with country code.");
    return phone.reportValidity();
  }
  window.open(`https://wa.me/${digits()}`, "_blank", "noopener");
});
