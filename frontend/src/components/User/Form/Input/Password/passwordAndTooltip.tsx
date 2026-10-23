import type {ChangeEventHandler, MouseEventHandler} from "react";
import Tooltip from "../../tooltip";
import RoundedPillInput from "../../../../Input/roundedPillInput";
import NoFocusButton from "../../../../Button/noFocusButton";
import closedEye from "../../../../../assets/icons/password/closed_eye.svg";
import openEye from "../../../../../assets/icons/password/eye_of_providence.svg";
import {useTheme} from "../../../../../contexts/theme-context";

/* Mindkét szem importált asset: a Vite a bundle-be ágyazza őket (a küszöb
   8 kB, lásd vite.config.js), így nincs értük külön letöltés, és nem villannak
   be későn. A nyitott szem svgo-val 24 kB → 6,4 kB lett. */

export type PasswordAndTooltipProps = {
    /* Melyik nézet: belépéskor NINCS jelszó-szabály-súgó (a meglévő jelszót nem
       kell szabályhoz igazítani), regisztrációkor van. */
    isLogin: boolean;
    isVisible: boolean;
    value: string;
    handleChange: ChangeEventHandler<HTMLInputElement>;
    handleClick: MouseEventHandler<HTMLButtonElement>;
};

export default function PasswordAndTooltip(props: PasswordAndTooltipProps) {
    const {isChecked} = useTheme();

    return (<>
        <label htmlFor="inputPassword" className="form-label ps-3 pe-1">Jelszó</label>

        {!props.isLogin && <Tooltip/>}

        <div className="input-group justify-content-end">
            <RoundedPillInput type={props.isVisible ? "text" : "password"} id="inputPassword" value={props.value}
                              autoComplete={props.isLogin ? "current-password" : "new-password"}
                              onChange={props.handleChange} autoFocus={false}
                              class={isChecked ? "bg-secondary bg-opacity-10" : "theme-focus"}/>
            {/* Rejtett jelszónál csukott szem, láthatónál a nyitott — az ikon azt
                mutatja, mi az AKTUÁLIS állapot, nem azt, mi történik kattintásra. */}
            <NoFocusButton onClick={props.handleClick} class="position-absolute z-index-6 pt-0 pe-0"
                           text={<img src={props.isVisible ? openEye : closedEye} width="42" height="45"
                                      alt={props.isVisible ? "Jelszó elrejtése" : "Jelszó megjelenítése"}/>}/>
        </div>
    </>);
}
