import type {ChangeEventHandler} from "react";

type RoundedPillInputProps = {
    /* Csak a jelszó-mezők adják meg (a szem-ikon váltogatja "password" és "text"
       között); a felhasználónévnél elmarad, ilyenkor a böngésző alapértelmezése,
       a "text" érvényes. A szűk unió azért jó, mert az <input type> több tucat
       értéke közül itt CSAK ez a kettő értelmes - egy elgépelt "pasword" néma
       szöveges mezőt adna, láthatatlanul olvasható jelszóval. */
    type?: "text" | "password";
    /* A JELSZÓKEZELŐNEK szóló jelzés: melyik mező a név, a meglévő és az új jelszó. KÖTELEZŐ,
       hogy minden mező kimondja: a pontos jelzés biztonsági nyereség, mert a jelszókezelő így
       a jó mezőt tölti ki, és regisztrációkor erős, véletlen jelszót ajánl (`new-password`) - az
       E2EE-nél a jelszó a mesterkulcs zárja. A munkamenet-fájlba ettől nem kerül semmi: a form
       `autocomplete="off"`-ja erősebb a mezők saját jelzésénél (MÉRVE, Chrome: a láthatóvá
       tett `new-password` mező sem került ki), l. privateFields.ts. */
    autoComplete: "username" | "current-password" | "new-password";
    id: string;
    value: string;
    onChange: ChangeEventHandler<HTMLInputElement>;
    autoFocus: boolean;
    class: string;
};

export default function RoundedPillInput(props: RoundedPillInputProps) {
    return (
        // A required itt bedrótozott: minden belépő-/regisztrációs mező kötelező.
        <input type={props.type} autoComplete={props.autoComplete} id={props.id} value={props.value}
               onChange={props.onChange} autoFocus={props.autoFocus} required
               className={props.class + " form-control rounded-pill"}/>
    );
}
