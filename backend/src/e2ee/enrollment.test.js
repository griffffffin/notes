/* AZ E2EE-BEIRATKOZÁS szerver-oldali kezelésének tesztjei: a validáció (higiénia, nem
   kriptó), a bors átlátszó kör-bezárása, és — a lényeg — hogy a bors TÉNYLEG véd: a
   tárolt `wrappedMk` más bors-titokkal NEM nyitható. */

const test = require("node:test");
const assert = require("node:assert");

// A bors-titok a teszthez (32 bájt base64), mielőtt az enrollment.js betölti a pepper.js-t.
process.env.E2EE_PEPPER = process.env.E2EE_PEPPER || Buffer.alloc(32, 1).toString("base64");

const {validateEnrollment, enrollmentToStore, projectEnrollment} = require("./enrollment");
const GOLDEN = require("../test/goldenVector.fixture");

/* A VALÓDI frontend-kóddal gyártott beiratkozás (arany-vektor): a becsomagolt mesterkulcs
   egy `e2ee1` boríték 48 bájtos titkos résszel, a só 16 bájt. (Korábban itt kitalált minta
   állt, „16 bájt" kommenttel — MÉRVE 14 bájt volt, és a 25 bájtos „wrappedMk" sem lehetett
   valódi becsomagolt kulcs. A szigorú validátor mellett az ilyen minta már nem menne át.) */
const validBody = () => ({
    wrappedMk: GOLDEN.wrappedMk,
    kdfSalt: GOLDEN.kdfSalt,
    kdf: {algorithm: "argon2id", memorySize: 65536, iterations: 3, parallelism: 1},
});
const base64 = (bytes) => Buffer.from(bytes).toString("base64");
const wrappedWithBlob = (blobBytes) => ["e2ee1", base64(Buffer.alloc(12, 1)), base64(Buffer.alloc(blobBytes, 2))].join(".");

test("a jó alakú beiratkozás átmegy (null hiba)", () => {
    assert.strictEqual(validateEnrollment(validBody()), null);
});

test("hiányzó/hibás mezőket elutasít", () => {
    const bad = (mutate) => {
        const body = validBody();
        mutate(body);
        return validateEnrollment(body);
    };
    assert.notStrictEqual(bad((b) => { delete b.wrappedMk; }), null);
    assert.notStrictEqual(bad((b) => { b.wrappedMk = "x".repeat(300); }), null); // túl hosszú
    assert.notStrictEqual(bad((b) => { b.wrappedMk = 123; }), null);             // nem string
    assert.notStrictEqual(bad((b) => { delete b.kdfSalt; }), null);
    assert.notStrictEqual(bad((b) => { delete b.kdf; }), null);
    assert.notStrictEqual(bad((b) => { b.kdf.algorithm = "pbkdf2"; }), null);    // nem támogatott
    assert.notStrictEqual(bad((b) => { b.kdf.memorySize = 4; }), null);          // tartomány alatt
    assert.notStrictEqual(bad((b) => { b.kdf.memorySize = 2000000; }), null);    // tartomány fölött
    assert.notStrictEqual(bad((b) => { b.kdf.iterations = 0; }), null);
    assert.notStrictEqual(bad((b) => { b.kdf.iterations = 2.5; }), null);        // nem egész
    assert.notStrictEqual(bad((b) => { b.kdf.parallelism = 99; }), null);
});

test("a becsomagolt mesterkulcs PONTOSAN egy 48 bájtos e2ee1-boríték", () => {
    const withWrapped = (wrappedMk) => validateEnrollment({...validBody(), wrappedMk});
    assert.strictEqual(withWrapped(wrappedWithBlob(48)), null);
    assert.notStrictEqual(withWrapped(wrappedWithBlob(47)), null);
    assert.notStrictEqual(withWrapped(wrappedWithBlob(49)), null);
    // Egy tartalom-boríték (más hosszú titkos rész) nem lehet becsomagolt mesterkulcs.
    assert.notStrictEqual(withWrapped(GOLDEN.ciphertext), null);
    // A szerver bors-borítéka sem (más jelölő).
    assert.notStrictEqual(withWrapped(wrappedWithBlob(48).replace("e2ee1", "pepper1")), null);
    // Laza base64 (záró sortörés).
    assert.notStrictEqual(withWrapped(GOLDEN.wrappedMk + "\n"), null);
});

test("a KDF-só kanonikus base64, PONTOSAN 16 bájt", () => {
    const withSalt = (kdfSalt) => validateEnrollment({...validBody(), kdfSalt});
    assert.strictEqual(withSalt(base64(Buffer.alloc(16, 3))), null);
    assert.notStrictEqual(withSalt(base64(Buffer.alloc(15, 3))), null);
    assert.notStrictEqual(withSalt(base64(Buffer.alloc(17, 3))), null);
    assert.notStrictEqual(withSalt(GOLDEN.kdfSalt.replace(/=+$/, "")), null);  // padding nélkül
    assert.notStrictEqual(withSalt(42), null);
});

test("a bors köre bezárul: tárolt alakból ugyanaz a wrappedMk jön vissza", () => {
    const stored = enrollmentToStore(validBody());
    const out = projectEnrollment(stored);

    assert.strictEqual(out.wrappedMk, validBody().wrappedMk);
    assert.strictEqual(out.kdfSalt, validBody().kdfSalt);
    assert.deepStrictEqual(out.kdf, validBody().kdf);
});

test("a TÁROLT wrappedMk borsozott — nem a nyers érték", () => {
    const stored = enrollmentToStore(validBody());

    assert.notStrictEqual(stored.wrappedMk, validBody().wrappedMk);
    assert.ok(stored.wrappedMk.startsWith("pepper1."));
    // A nyers wrappedMk NINCS benne olvashatóan a tárolt (borsozott) alakban.
    assert.ok(!stored.wrappedMk.includes(validBody().wrappedMk));
});

test("MÁSIK bors-titokkal a tárolt wrappedMk NEM nyitható (a bors tényleg véd)", () => {
    const original = process.env.E2EE_PEPPER;
    try {
        process.env.E2EE_PEPPER = Buffer.alloc(32, 1).toString("base64");
        const stored = enrollmentToStore(validBody());

        // Egy kiszivárgott dumpot elképzelve: a támadónak MÁS (vagy semmilyen) bors-titka van.
        process.env.E2EE_PEPPER = Buffer.alloc(32, 2).toString("base64");
        assert.throws(() => projectEnrollment(stored));
    } finally {
        process.env.E2EE_PEPPER = original;
    }
});

test("a nem kanonikus bors-titkot a szerver elutasítja (nem dekódolja „véletlenül” 32 bájtra)", () => {
    /* Egy záró sortörés vagy szóköz mellett a laza dekódoló ugyanazt a 32 bájtot adná, és a
       hibás konfiguráció észrevétlen maradna (l. envelope.js canonicalBase64). */
    const original = process.env.E2EE_PEPPER;
    try {
        const valid = Buffer.alloc(32, 4).toString("base64");
        process.env.E2EE_PEPPER = valid;
        assert.doesNotThrow(() => enrollmentToStore(validBody()), "KONTROLL: a kanonikus titok működik");
        for (const lax of [valid + "\n", " " + valid, valid.replace(/=+$/, "")]) {
            process.env.E2EE_PEPPER = lax;
            assert.throws(() => enrollmentToStore(validBody()), /kanonikus/, JSON.stringify(lax));
        }
    } finally {
        process.env.E2EE_PEPPER = original;
    }
});

test("a be nem iratkozott (régi) fiókra null — nincs mit feloldani", () => {
    assert.strictEqual(projectEnrollment({name: "regi"}), null);
    assert.strictEqual(projectEnrollment({wrappedMk: "x"}), null); // kdf nélkül nem beiratkozott
});
