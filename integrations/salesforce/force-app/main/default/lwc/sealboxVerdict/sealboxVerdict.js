import { LightningElement, api, wire } from "lwc";
import { getRecord, getFieldValue } from "lightning/uiRecordApi";
import lookup from "@salesforce/apex/SealboxGate.lookup";

const TITLES = {
    ship: "Ship it",
    reject: "Do not ship",
    hold: "Not proven yet",
    running: "Collecting evidence"
};

const TONES = {
    ship: "slds-theme_success",
    reject: "slds-theme_error",
    hold: "slds-theme_warning",
    running: "slds-theme_info"
};

export default class SealboxVerdict extends LightningElement {
    @api recordId;
    @api objectApiName;
    @api field = "Sealbox_Change__c";
    @api reference;

    result;
    error;
    loading = false;
    linked;

    get fields() {
        return this.recordId && this.objectApiName && this.field ? [`${this.objectApiName}.${this.field}`] : undefined;
    }

    @wire(getRecord, { recordId: "$recordId", fields: "$fields" })
    record({ data, error }) {
        if (data) {
            this.linked = getFieldValue(data, this.fields[0]);
            this.load();
        } else if (error) {
            this.error = "This page cannot read the field that links the change.";
        }
    }

    connectedCallback() {
        if (!this.recordId && this.reference) {
            this.linked = this.reference;
            this.load();
        }
    }

    async load() {
        this.error = undefined;
        if (!this.linked) {
            this.result = undefined;
            return;
        }
        this.loading = true;
        try {
            this.result = await lookup({ reference: this.linked });
        } catch (e) {
            this.result = undefined;
            this.error = (e && e.body && e.body.message) || "Sealbox did not answer.";
        } finally {
            this.loading = false;
        }
    }

    handleRefresh() {
        this.load();
    }

    get empty() {
        return !this.loading && !this.error && !this.linked;
    }

    get title() {
        return this.result ? TITLES[this.result.verdict] || this.result.verdict : "";
    }

    get badgeClass() {
        return `verdict slds-badge ${this.result ? TONES[this.result.verdict] || "" : ""}`;
    }

    get arms() {
        return (this.result?.arms || []).map((a) => ({
            key: a.arm,
            label: `${a.name} (${a.arm})`,
            decision: a.decision,
            why: a.reasons && a.reasons.length ? a.reasons.join(". ") : "Not enough evidence yet"
        }));
    }
}
