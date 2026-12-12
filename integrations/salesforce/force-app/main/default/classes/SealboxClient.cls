public with sharing class SealboxClient {
    public class SealboxException extends Exception {}

    public static final String CREDENTIAL = 'callout:Sealbox';

    public static Object send(String method, String path, Map<String, Object> body) {
        HttpRequest req = new HttpRequest();
        req.setEndpoint(CREDENTIAL + path);
        req.setMethod(method);
        req.setTimeout(20000);
        req.setHeader('Accept', 'application/json');
        req.setHeader('User-Agent', 'sealbox-salesforce/0.4.0');
        if (body != null) {
            req.setHeader('Content-Type', 'application/json');
            req.setHeader('Idempotency-Key', newKey());
            req.setBody(JSON.serialize(body));
        }
        HttpResponse res = new Http().send(req);
        Integer status = res.getStatusCode();
        Object parsed = String.isBlank(res.getBody()) ? null : JSON.deserializeUntyped(res.getBody());
        if (status >= 200 && status < 300) {
            return parsed;
        }
        throw new SealboxException('Sealbox answered ' + status + ': ' + message(parsed));
    }

    public static String query(Map<String, String> params) {
        List<String> parts = new List<String>();
        for (String key : params.keySet()) {
            parts.add(EncodingUtil.urlEncode(key, 'UTF-8') + '=' + EncodingUtil.urlEncode(params.get(key), 'UTF-8'));
        }
        return parts.isEmpty() ? '' : '?' + String.join(parts, '&');
    }

    public static String text(Object value) {
        if (value == null) {
            return null;
        }
        return value instanceof String ? (String) value : JSON.serialize(value);
    }

    private static String message(Object parsed) {
        if (parsed instanceof Map<String, Object>) {
            Object err = ((Map<String, Object>) parsed).get('error');
            if (err instanceof Map<String, Object>) {
                return String.valueOf(((Map<String, Object>) err).get('message'));
            }
        }
        return 'no details';
    }

    private static String newKey() {
        return EncodingUtil.convertToHex(Crypto.generateAesKey(128));
    }
}
