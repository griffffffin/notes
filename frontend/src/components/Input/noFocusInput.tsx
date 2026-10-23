import type {ChangeEventHandler} from "react";
import {PRIVATE_FIELD} from "../../privateFields";
import type {TodoColor} from "../../todoColors";

type NoFocusInputProps = {
    /* Opcionális: csak ott van rá szükség, ahol egy <label> vagy egy húzható elem
       hivatkozik a mezőre (a listaelemek a saját azonosítójukat adják ide). */
    id?: string;
    value: string;
    onChange: ChangeEventHandler<HTMLInputElement>;
    placeholder: string;
    autoFocus: boolean;
    required: boolean;
    color: TodoColor;
    class: string;
};

/* A mező MINDIG tartalmat fogad (a to-do címe, listaeleme, kategóriája), ezért a böngésző
   mentéseit és a billentyűzet-javaslatokat kikapcsoló attribútumok itt, a komponensben
   állnak, nem a hívókon (privateFields.ts). Hívónként megadva egy új mezőről könnyen
   lemaradnának; a „Listaelem" mezőről le is maradt. */
export default function NoFocusInput(props: NoFocusInputProps) {
    return (
        <input {...PRIVATE_FIELD} id={props.id} value={props.value} onChange={props.onChange}
               placeholder={props.placeholder} autoFocus={props.autoFocus} required={props.required}
               className={props.class + " form-control no-focus bg-transparent text-" + props.color}/>
    );
}
