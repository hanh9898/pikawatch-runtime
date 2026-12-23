func GetJSON(url string) ([]byte, error) {
	body, err := Fetch(url)
	return body, err
}
