const router = require("express").Router();
const {deviceSecretFor} = require("../../deviceSecrets");
const serverError = require("../../serverError");

/* A BEJELENTKEZETT FELHASZNÁLÓ EGY ESZKÖZÉNEK TITKA. A miértje (mit véd, mit nem, az életciklusa és a
   plafon) a deviceSecrets.js élén; itt csak a végpont dolga áll.

   AUTH MÖGÖTT, és a felhasználót meg a munkamenet verzióját a TOKENBŐL vesszük (request.userId,
   request.tokenVersion) — a törzsből csak az eszköz-azonosító jön, validálva (validateDevice.js).

   A VÁLASZ CSAK A TITOK, a nyers base64 szöveg — mint a /drafts/key-nél. A tárolt alak (borsozott
   boríték), a lejárati nap és a fiók többi eszköze nem megy ki; és hogy a titok most született-e, azt sem
   mondjuk meg (mindkét esetben 200): a kliensnek ez nem kell, a saját kulcs-ujjlenyomatából úgyis látja.

   A VISSZAVONT MUNKAMENET 401, ugyanazzal a szöveggel, mint az auth-é: a kérés közben egy másik eszköz
   kijelentkezett (deviceSecrets.js sameSession), tehát ennek a kérésnek a tokenje már halott. */
module.exports = router.post("/", async (request, response) => {
    try {
        const result = await deviceSecretFor(request.userId, request.tokenVersion, request.body.deviceId);
        if (result.revoked) return response.status(401).json("A munkamenet visszavonva.");
        return response.json(result.secret);
    } catch (error) {
        return serverError(response, error, "Devices.secret");
    }
});
