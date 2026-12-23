func RunAll(jobs []Job) {
	for _, job := range jobs {
		go func(j Job) {
			j.Run()
		}(job)
	}
}
