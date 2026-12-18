import {loadCharacter} from "./firebase.js";

import {updateLifepath} from "./importers/lifepath.js";
import {updateStats} from "./importers/stats.js";
import {updateSkills} from "./importers/skills.js";
import {updateRoles} from "./importers/roles.js";
import {updateMoney} from "./importers/money.js";

import {importItems} from "./importers/items.js";

const CHARACTER_TYPE_MAP = {
    0: 'Character',
    1: 'NPC',
}

let currentDialog;

Hooks.on("getActorSheetHeaderButtons", getActorSheetHeaderButtons);
Hooks.on("getHeaderControlsCPRCharacterActorSheet", getActorSheetHeaderControls);
Hooks.on("getHeaderControlsCPRMookActorSheet", getActorSheetHeaderControls);

/* -------------------------------------------- */
/*  Header Button                               */

/* -------------------------------------------- */

function getActorSheetHeaderControls(sheet, controls) {
    if (game.system.id !== "cyberpunk-red-core" || !game.user.can("FILES_UPLOAD")) return;
    if (controls.some(control => control.action === "aolkin-cyberpunkred-importer")) return;

    controls.unshift({
        action: "aolkin-cyberpunkred-importer",
        label: "CPRImporter.Dialog.ImportButton",
        icon: "fa-solid fa-cloud-arrow-down",
        onClick: () => startImport(sheet)
    });
}

/**
 * @param {ActorSheet} sheet
 * @param {ApplicationHeaderButton[]} buttons
 */
function getActorSheetHeaderButtons(sheet, buttons) {
    const {CPRCharacterActorSheet, CPRMookActorSheet} = game.cpr?.apps ?? {};
    const isImportSheet =
        (CPRCharacterActorSheet && sheet instanceof CPRCharacterActorSheet)
        || (CPRMookActorSheet && sheet instanceof CPRMookActorSheet);

    if (!game.user.can("FILES_UPLOAD") || !isImportSheet) return;

    buttons.unshift({
        label: game.i18n.localize("CPRImporter.Dialog.ImportButton"),
        icon: "fa-solid fa-cloud-arrow-down",
        class: "aolkin-cyberpunkred-importer",
        onclick: () => startImport(sheet)
    });
}

/* -------------------------------------------- */
/*  Helpers                                     */

/* -------------------------------------------- */

function isV2Character(character) {
    return character.version === 2;
}

function getCharacterType(character) {
    if (isV2Character(character)) {
        return character.characterType;
    }

    return game.i18n.localize(CHARACTER_TYPE_MAP[character.character_type_id]);
}

function isQuickInsertAvailable() {
    return window.QuickInsert !== undefined;
}

function isUsingMookSheet(actor) {
    const currentSheetClass = actor?.flags?.core?.sheetClass ||
        game.settings.get("core", "sheetClasses")?.Actor?.[actor.type];

    return currentSheetClass === 'cyberpunk-red-core.CPRMookActorSheet';
}

/* -------------------------------------------- */
/*  Dialog                                      */

/* -------------------------------------------- */

function startImport(sheet) {
    currentDialog?.close();

    class ImportDialog extends Dialog {
        activateListeners(html) {
            super.activateListeners(html);
            setupImportDialog(this, sheet, html);
        }
    }

    const dialog = new ImportDialog({
        title: game.i18n.localize(
            "CPRImporter.Dialog.Title"
        ),
        // language=HTML
        content: `
            <div class="character-import">
                <label class="character-import-label">
                    ${game.i18n.localize("CPRImporter.Dialog.Label")}
                </label>
                <input
                        class="character-import-code"
                        type="text"
                        placeholder="${game.i18n.localize("CPRImporter.Dialog.Placeholder")}"
                />

                <div class="character-import-text">
                    <div class="character-import-name"></div>
                    <div class="character-import-message"></div>
                </div>
                <button type="button" class="character-import-submit" disabled>
                    <i class="fa-solid fa-cloud-arrow-down"></i>
                    ${game.i18n.localize("CPRImporter.Dialog.ImportButton")}
                </button>
            </div>`,

        buttons: {},

        close: () => {
            if (currentDialog === dialog) {
                currentDialog = undefined;
            }
        }
    }, {
        classes: ["dialog", "cyberpunkred-importer-dialog"]
    });

    currentDialog = dialog;
    dialog.render(true);
}

function setupImportDialog(dialog, sheet, html) {
    // Foundry may pass multiple top-level elements (content and buttons).
    const roots = html instanceof Element ? [html] : Array.from(html);
    const findElement = selector => {
        for (const root of roots) {
            if (root.matches?.(selector)) return root;
            const element = root.querySelector?.(selector);
            if (element) return element;
        }
        return null;
    };

    const input = findElement(
        ".character-import-code"
    );

    const nameDisplay = findElement(
        ".character-import-name"
    );

    const messageDisplay = findElement(
        ".character-import-message"
    );

    const importButton = findElement(
        ".character-import-submit"
    );

    if (!input || !nameDisplay || !messageDisplay || !importButton) {
        console.error("Cyberpunk RED Importer: dialog elements not found", {html});
        return;
    }

    importButton.disabled = true;
    importButton.addEventListener("click", async () => {
        if (!dialog.characterData) return;
        const characterData = dialog.characterData;
        await dialog.close();
        await importCharacter(characterData, sheet.actor);
    });
    let lastCode = "";
    let requestId = 0;

    input.addEventListener("input", async (event) => {
        const code = event.target.value
            .toUpperCase()
            .trim();

        event.target.value = code;

        if (code === lastCode) return;
        lastCode = code;
        const currentRequest = ++requestId;
        dialog.characterData = undefined;
        importButton.disabled = true;

        if (!/^[A-Z0-9]{6}$/.test(code)) {
            importButton.disabled = true;

            if (code.length > 0) {
                nameDisplay.textContent = game.i18n.localize("CPRImporter.Status.InvalidCode");
                nameDisplay.classList.add("invalid-code");
            } else {
                nameDisplay.textContent = "";
            }

            messageDisplay.innerHTML = "";
            return;
        }

        try {
            nameDisplay.textContent = game.i18n.localize("CPRImporter.Status.Loading");

            nameDisplay.classList.remove(
                "invalid-code"
            );

            const characterData = await loadCharacter(code);
            if (currentRequest !== requestId) return;
            dialog.characterData = characterData;
            importButton.disabled = false;
            const characterType = getCharacterType(characterData);
            nameDisplay.textContent =
                game.i18n.format(
                    "CPRImporter.Import.CharacterToImport",
                    {
                        type: characterType,
                        name: characterData.name
                    }
                );

            const importMessages = [];

            if (!isQuickInsertAvailable()) {
                importMessages.push(
                    game.i18n.localize("CPRImporter.Messages.QuickInsertRequired")
                );
            }

            if (isUsingMookSheet(sheet.actor)) {
                importMessages.push(
                    game.i18n.localize("CPRImporter.Messages.MookSheetWarning")
                );
            }

            messageDisplay.innerHTML =
                importMessages.length > 0
                    ? importMessages.join("<br>")
                    : "";

        } catch (error) {
            if (currentRequest !== requestId) return;
            console.error(error);

            importButton.disabled = true;

            nameDisplay.textContent =
                error.message ?? String(error);

            nameDisplay.classList.add(
                "invalid-code"
            );
        }
    });
}

/* -------------------------------------------- */
/*  Import */

/* -------------------------------------------- */

async function importCharacter(data, actor) {
    if (
        actor.type !== "character"
        && actor.type !== "mook"
    ) {
        throw new Error(
            "Can only import to characters and mooks"
        );
    }

    console.info(
        "Importing character",
        data,
        "to actor",
        actor
    );

    const originalSheetClass =
        actor.getFlag("core", "sheetClass") ?? "";

    const mustReconfigureSheetClass =
        isUsingMookSheet(actor);

    if (mustReconfigureSheetClass) {
        console.warn(
            `Temporarily configuring ${actor.name} `
            + "to use the Player Character sheet during import."
        );

        await actor.setFlag(
            "core",
            "sheetClass",
            "cyberpunk-red-core.CPRCharacterActorSheet"
        );
    }

    const forWhom =
        `${data.name} from ${data.code_to_character}`;

    const isV2 = isV2Character(data);

    try {
        await updateLifepath(data, actor);

        ui.notifications.info(
            `Importing roles for ${forWhom}.`
        );
        await updateRoles(data, actor);

        ui.notifications.info(
            `Importing skills for ${forWhom}.`
        );
        await updateSkills(data, actor, isV2);
        await updateStats(data, actor, isV2);

        ui.notifications.info(
            `Importing money for ${forWhom}.`
        );

        await updateMoney(data, actor);

        if (isQuickInsertAvailable()) {
            ui.notifications.info(
                `Importing items for ${forWhom}.`
            );

            if (!QuickInsert.hasIndex) {
                console.warn(
                    "Quick Insert index must be built before importing."
                );

                await QuickInsert.forceIndex();
            }

            await importItems(data, actor);
        } else {
            ui.notifications.warn(
                "Items such as gear and cyberware "
                + "were not imported. Install the "
                + "Quick Insert module to import them."
            );
        }

        if (isQuickInsertAvailable()) {
            ui.notifications.info(
                `Done importing character ${forWhom}.`
            );
        } else {
            ui.notifications.info(
                `Done importing character ${forWhom}. `
                + "Gear and cyberware were not imported."
            );
        }
    } catch (error) {
        const errorMessage =
            `Failed to import ${forWhom}.`;

        ui.notifications.error(errorMessage);

        console.error(errorMessage, error);

    } finally {
        if (mustReconfigureSheetClass) {
            await actor.setFlag(
                "core",
                "sheetClass",
                originalSheetClass
            );
        }
    }
}
