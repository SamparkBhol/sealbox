import { createElement } from "lwc";
import { getRecord } from "lightning/uiRecordApi";
import SealboxVerdict from "c/sealboxVerdict";
import lookup from "@salesforce/apex/SealboxGate.lookup";

jest.mock("@salesforce/apex/SealboxGate.lookup", () => ({ default: jest.fn() }), { virtual: true });

const SHIP = {
    change: "chg_1",
    verdict: "ship",
    ship: true,
    done: true,
    url: "https://sealbox.test/w/acme/c/chg_1",
    arms: [{ arm: "c1", name: "prompt v13", decision: "ship", reasons: ["shown that correct improves", "shown that latency does not drop more than 5.0 points"] }]
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(props) {
    const el = createElement("c-sealbox-verdict", { is: SealboxVerdict });
    Object.assign(el, props);
    document.body.appendChild(el);
    return el;
}

afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
    jest.clearAllMocks();
});

describe("c-sealbox-verdict", () => {
    it("reads the linked field and shows the verdict with reasons", async () => {
        lookup.mockResolvedValue(SHIP);
        const el = mount({ recordId: "500000000000001AAA", objectApiName: "Case" });
        getRecord.emit({ apiName: "Case", fields: { Sealbox_Change__c: { value: "SUP-42", displayValue: null } } });
        await flush();
        await flush();
        expect(lookup).toHaveBeenCalledWith({ reference: "SUP-42" });
        const badge = el.shadowRoot.querySelector(".verdict");
        expect(badge.textContent).toBe("Ship it");
        expect(badge.className).toContain("slds-theme_success");
        const arm = el.shadowRoot.querySelector(".arm");
        expect(arm.textContent).toContain("prompt v13 (c1): ship");
        expect(arm.textContent).toContain("shown that correct improves. shown that latency");
        expect(el.shadowRoot.querySelector("a.open").href).toBe(SHIP.url);
    });

    it("asks for a link when the field is empty", async () => {
        const el = mount({ recordId: "500000000000001AAA", objectApiName: "Case" });
        getRecord.emit({ apiName: "Case", fields: { Sealbox_Change__c: { value: null, displayValue: null } } });
        await flush();
        expect(lookup).not.toHaveBeenCalled();
        expect(el.shadowRoot.querySelector(".empty")).not.toBeNull();
    });

    it("shows the server message when Sealbox refuses", async () => {
        lookup.mockRejectedValue({ body: { message: "Sealbox answered 404: No change matches." } });
        const el = mount({ reference: "chg_missing" });
        await flush();
        await flush();
        expect(el.shadowRoot.querySelector(".error").textContent).toBe("Sealbox answered 404: No change matches.");
        expect(el.shadowRoot.querySelector(".verdict")).toBeNull();
    });

    it("checks again on refresh and shows a reject", async () => {
        lookup.mockResolvedValueOnce({ ...SHIP, verdict: "running", ship: false, done: false, arms: [{ arm: "c1", name: "v2", decision: "running", reasons: [] }] });
        const el = mount({ reference: "chg_1" });
        await flush();
        await flush();
        expect(el.shadowRoot.querySelector(".verdict").textContent).toBe("Collecting evidence");
        expect(el.shadowRoot.querySelector(".arm").textContent).toContain("Not enough evidence yet");
        lookup.mockResolvedValueOnce({ ...SHIP, verdict: "reject", ship: false, arms: [{ arm: "c1", name: "v2", decision: "reject", reasons: ["shown that quality drops"] }] });
        el.shadowRoot.querySelector("lightning-button-icon").click();
        await flush();
        await flush();
        expect(lookup).toHaveBeenCalledTimes(2);
        expect(el.shadowRoot.querySelector(".verdict").className).toContain("slds-theme_error");
    });
});
