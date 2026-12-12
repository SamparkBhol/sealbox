@IsTest
public class SealboxMock implements HttpCalloutMock {
    public Integer status;
    public String body;
    public List<HttpRequest> seen = new List<HttpRequest>();

    public SealboxMock(Integer status, String body) {
        this.status = status;
        this.body = body;
    }

    public HttpResponse respond(HttpRequest req) {
        seen.add(req);
        HttpResponse res = new HttpResponse();
        res.setStatusCode(status);
        res.setHeader('Content-Type', 'application/json');
        res.setBody(body);
        return res;
    }
}
