public with sharing class SealboxGate {
    private static final Pattern ISSUE_KEY = Pattern.compile('^[A-Z][A-Z0-9_]+-\\d+$');
    private static final Pattern FIELD_NAME = Pattern.compile('^[A-Za-z][A-Za-z0-9_]{0,79}$');

    public class Arm {
        @AuraEnabled public String arm;
        @AuraEnabled public String name;
        @AuraEnabled public String decision;
        @AuraEnabled public List<String> reasons;
    }

    public class Verdict {
        @AuraEnabled public String change;
        @AuraEnabled public String verdict;
        @AuraEnabled public Boolean ship;
        @AuraEnabled public Boolean done;
        @AuraEnabled public String url;
        @AuraEnabled public List<Arm> arms;
    }

    @AuraEnabled
    public static Verdict lookup(String reference) {
        String ref = reference == null ? '' : reference.trim();
        if (String.isBlank(ref)) {
            throw failure('No Sealbox change is linked to this record.');
        }
        Map<String, String> params = new Map<String, String>();
        if (ISSUE_KEY.matcher(ref.toUpperCase()).matches()) {
            params.put('jira', ref.toUpperCase());
        } else {
            params.put('change', ref);
        }
        try {
            Object raw = SealboxClient.send('GET', '/gate' + SealboxClient.query(params), null);
            return (Verdict) JSON.deserialize(JSON.serialize(raw), Verdict.class);
        } catch (SealboxClient.SealboxException e) {
            throw failure(e.getMessage());
        }
    }

    @AuraEnabled
    public static Verdict forRecord(Id recordId, String fieldName) {
        if (recordId == null || fieldName == null || !FIELD_NAME.matcher(fieldName).matches()) {
            throw failure('Choose a text field that holds the Sealbox change id or Jira key.');
        }
        String objectName = recordId.getSObjectType().getDescribe().getName();
        String soql = 'SELECT ' + String.escapeSingleQuotes(fieldName) + ' FROM ' + objectName + ' WHERE Id = :recordId';
        List<SObject> rows = Database.queryWithBinds(soql, new Map<String, Object>{ 'recordId' => recordId }, AccessLevel.USER_MODE);
        if (rows.isEmpty()) {
            throw failure('Record not found.');
        }
        return lookup((String) rows[0].get(fieldName));
    }

    private static AuraHandledException failure(String message) {
        AuraHandledException e = new AuraHandledException(message);
        e.setMessage(message);
        return e;
    }
}
