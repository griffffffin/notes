import {expect} from "vitest";

/* A beírt szöveget hordozó mezők: a textarea és a szöveges inputok. (A jelölőnégyzet vagy a
   gomb nem hordoz beírt szöveget.) */
const TEXT_FIELDS = 'textarea, input:not([type]), input[type="text"], input[type="search"]';

/* A form kizárja a mezőit a böngésző munkamenet-mentéséből (privateFields.ts PRIVATE_FORM). A
   belépési és a feloldó formnak csak ennyi kell: a mezőik a jelszókezelőnek szóló saját jelzést
   viselnek, és a form `off`-ja erősebb náluk (mérve). */
export function expectPrivateForm(form: Element | null): asserts form is HTMLFormElement {
    if (!(form instanceof HTMLFormElement)) throw new Error("A mező nem formban áll.");
    expect(form.getAttribute("autocomplete")).toBe("off");
}

/* A szerkesztő formja, és a lap MINDEN szövegmezője kikapcsolja a böngésző saját mentéseit
   és a billentyűzet-javaslatokat (privateFields.ts). A lap összes mezőjét nézzük, nem csak a
   formét: ha egy mező a formon kívülre kerül, a form attribútuma nem védi, a mezőé igen.

   Bukáskor a hibás mezők HTML-je kerül a kimenetbe, hogy azonnal látszódjon, melyik csúszott
   ki. */
export function expectPrivateEditor(form: Element | null): void {
    expectPrivateForm(form);

    const fields = [...document.querySelectorAll(TEXT_FIELDS)];
    expect(fields).not.toHaveLength(0);
    const exposed = fields
        .filter((field) => field.getAttribute("autocomplete") !== "off"
            || field.getAttribute("autocorrect") !== "off")
        .map((field) => field.outerHTML);
    expect(exposed).toEqual([]);
}
